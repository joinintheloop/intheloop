import Foundation
import Testing
@testable import InLoopKit

func scratchStore(_ name: String = #function) -> FileStore {
    FileStore(directory: FileManager.default.temporaryDirectory
        .appending(path: "inloopkit-\(name.filter(\.isLetter))-\(UUID().uuidString)"))
}

/// A Mac that can be switched off, counts what it got, and applies an id once (the ledger).
actor FakeMac: MacTransport {
    var up = true
    var received: [String] = []
    var applied: [String: CallResult] = [:]
    /// Calls that reach the Mac but whose answer is lost on the way back.
    var dropAnswers = 0
    var refuse: Set<String> = []

    func setUp(_ v: Bool) { up = v }
    func dropNext(_ n: Int) { dropAnswers = n }
    func refuseText(_ t: String) { refuse.insert(t) }

    func hello() async throws -> Hello {
        guard up else { throw TransportError.unreachable("down") }
        return Hello(mac: "Fake")
    }

    func call(_ envelope: PhoneEnvelope) async throws -> CallResult {
        guard up else { throw TransportError.unreachable("down") }
        received.append(envelope.id)
        let result: CallResult
        if var r = applied[envelope.id] {
            r.repeat = true
            result = r
        } else {
            let text = envelope.call?.args.last?.string ?? ""
            result = refuse.contains(text) ? CallResult(for: envelope.id, ok: false, error: "No.") : CallResult(for: envelope.id, ok: true)
            applied[envelope.id] = result
        }
        if dropAnswers > 0 {
            dropAnswers -= 1
            throw TransportError.unreachable("answer lost")
        }
        return result
    }

    nonisolated func events() -> AsyncThrowingStream<PhoneEnvelope, Error> { AsyncThrowingStream { $0.finish() } }
    func snapshot(_ request: SnapshotRequest) async throws -> PhoneEnvelope { throw TransportError.unreachable("down") }
}

@Suite("The outbox")
struct OutboxTests {
    func note(_ text: String, _ project: String = "crumb") -> PhoneEnvelope {
        .call(PhoneMethod.workNote, [.string(project), .string(text)])
    }

    @Test func refusesLiveCalls() async throws {
        let box = Outbox(store: nil)
        for method in [PhoneMethod.meetingStart, PhoneMethod.meetingAnswer, PhoneMethod.meetingLeave, PhoneMethod.meetingSay, PhoneMethod.meetingNext] {
            await #expect(throws: Outbox.EnqueueError.self) { try await box.enqueue(.call(method, [])) }
        }
        try await box.enqueue(.call(PhoneMethod.answerQuestion, ["crumb", "q_logo", "The drawn one"]))
        #expect(await box.items.first?.questionId == "q_logo")
    }

    @Test func deliversInOrderAndStopsWhenTheMacGoes() async throws {
        let mac = FakeMac()
        let box = Outbox(store: nil)
        let a = try await box.enqueue(note("one"))
        let b = try await box.enqueue(note("two"))
        let c = try await box.enqueue(note("three"))
        await mac.setUp(false)
        #expect(await box.drain(via: mac, ignoreBackoff: true) == 0)
        #expect(await box.items.map(\.state) == [.queued, .queued, .queued])
        #expect(await box.items[0].attempts == 1)
        await mac.setUp(true)
        #expect(await box.drain(via: mac, ignoreBackoff: true) == 3)
        #expect(await mac.received == [a.id, b.id, c.id])
        #expect(await box.items.map(\.state) == [.sent, .sent, .sent])
    }

    @Test func retriesWithTheSameIdAndTheMacAppliesItOnce() async throws {
        let mac = FakeMac()
        let box = Outbox(store: nil)
        let item = try await box.enqueue(note("green button"))
        // The Mac got it, but the answer never came back: unknown, so it's still queued.
        await mac.dropNext(1)
        #expect(await box.drain(via: mac, ignoreBackoff: true) == 0)
        #expect(await box.items[0].state == .queued)
        #expect(await box.drain(via: mac, ignoreBackoff: true) == 1)
        #expect(await mac.received == [item.id, item.id])
        #expect(await mac.applied.count == 1)
        #expect(await box.items[0].state == .sent)
    }

    @Test func aRejectionDoesNotBlockTheRest() async throws {
        let mac = FakeMac()
        await mac.refuseText("bad")
        let box = Outbox(store: nil)
        try await box.enqueue(note("bad"))
        try await box.enqueue(note("good"))
        await box.drain(via: mac, ignoreBackoff: true)
        let items = await box.items
        #expect(items.map(\.state) == [.rejected, .sent])
        #expect(items[0].message == "No.")
    }

    @Test func backsOffBetweenTries() async throws {
        let mac = FakeMac()
        await mac.setUp(false)
        let box = Outbox(store: nil)
        let t0 = Date(timeIntervalSince1970: 1000)
        try await box.enqueue(note("x"), at: t0)
        #expect(await box.nextDue(at: t0) != nil)
        await box.drain(via: mac, at: { t0 })
        #expect(await box.nextDue(at: t0.addingTimeInterval(1)) == nil)
        #expect(await box.nextDue(at: t0.addingTimeInterval(2)) != nil)
        #expect(Outbox.backoff(10) == 60)
    }

    @Test func survivesARestartAndWaitingGoesBackToQueued() async throws {
        let store = scratchStore()
        defer { store.removeAll() }
        let mac = FakeMac()
        let first = Outbox(store: store)
        let item = try await first.enqueue(note("kept"))
        // Simulate a quit mid-send: persisted as waiting.
        var items = await first.items
        items[0].state = .waiting
        try store.write(items, to: "outbox")
        let second = Outbox(store: store)
        #expect(await second.items.map(\.state) == [.queued])
        #expect(await second.items.first?.id == item.id)
        await second.drain(via: mac, ignoreBackoff: true)
        #expect(await mac.received == [item.id])
    }

    @Test func liveCallsAreNeverReplayedAfterAGap() async throws {
        let mac = FakeMac()
        await mac.setUp(false)
        let start = PhoneEnvelope.call(PhoneMethod.meetingStart, ["crumb", .null, ["channel": "phone"]])
        let outcome = await LiveCall.send(start, via: mac)
        #expect(outcome == .notDelivered("That didn't reach your Mac."))
        await mac.setUp(true)
        // Nothing was kept to replay: the Mac never sees that start.
        #expect(await mac.received.isEmpty)
        // A blip within the retry window goes again with the same id, once.
        await mac.dropNext(1)
        let answer = PhoneEnvelope.call(PhoneMethod.meetingAnswer, [Answer.choice(id: "a", optionId: "B").json])
        guard case let .answered(r) = await LiveCall.send(answer, via: mac) else { Issue.record("not answered"); return }
        #expect(r.repeat == true)
        #expect(await mac.received == [answer.id, answer.id])
        // After a reconnect (the connection isn't the one it started on), no retry at all.
        await mac.dropNext(1)
        let leave = PhoneEnvelope.call(PhoneMethod.meetingLeave, [])
        #expect(await LiveCall.send(leave, via: mac, connectionIsCurrent: { false }) == .notDelivered("That didn't reach your Mac."))
        #expect(await mac.received.filter { $0 == leave.id }.count == 1)
    }
}
