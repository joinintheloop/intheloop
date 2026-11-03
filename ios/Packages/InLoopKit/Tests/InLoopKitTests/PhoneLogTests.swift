import Foundation
import Testing
@testable import InLoopKit

/// ADR-086: the phone's own log, kept in rolling files and sent to the Mac.
@Suite("Phone log (ADR-086)")
struct PhoneLogTests {
    private func scratch(_ name: String = #function) -> URL {
        FileManager.default.temporaryDirectory.appending(path: "inloopkit-log-\(name.filter(\.isLetter))-\(UUID().uuidString)")
    }

    @Test func rotatesAtTheCapAndKeepsTheLastFiles() throws {
        let dir = scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = LogStore(directory: dir, maxFileBytes: 4_000, keepFiles: 3)
        for i in 1...300 { store.append(.info, .voice, "line \(i) " + String(repeating: "x", count: 40)) }
        store.flush()
        let names = Set(try FileManager.default.contentsOfDirectory(atPath: dir.path))
        #expect(names.contains("phone.jsonl"))
        #expect(names.contains("phone.1.jsonl"))
        #expect(names.contains("phone.2.jsonl"))
        #expect(!names.contains("phone.3.jsonl"))
        for f in store.files {
            let size = try FileManager.default.attributesOfItem(atPath: f.path)[.size] as? Int ?? 0
            #expect(size <= 4_000)
        }
        // About three files' worth survives, in order, ending with the newest line.
        let seqs = store.linesOnDisk().map(\.seq)
        #expect(seqs == seqs.sorted())
        #expect(seqs.last == 300)
        #expect(seqs.count < 300 && seqs.count > 60)
    }

    @Test func aRelaunchCarriesOnTheSeqAndStillSendsWhatTheMacNeverGot() {
        let dir = scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let first = LogStore(directory: dir)
        for i in 1...5 { first.append(.info, .transport, "line \(i)") }
        first.acknowledge(through: 3)
        first.flush()
        let again = LogStore(directory: dir)
        #expect(again.install == first.install)
        #expect(again.lastSeq == 5)
        #expect(again.unsent().map(\.seq) == [4, 5])
        #expect(again.append(.info, .app, "after").seq == 6)
    }

    @Test func batchesFitConnectsSealedCommand() async throws {
        let store = LogStore(directory: nil)
        for i in 1...2_000 { store.append(.debug, .recognizer, "partial \(i): " + String(repeating: "y", count: 120)) }
        let shipper = LogShipper(store: store, app: "1.0 (42)")
        let batch = LogShipper.batch(store.unsent())
        #expect(!batch.isEmpty && batch.count < 2_000)
        #expect(batch.map(\.seq) == Array(1...batch.count))
        let env = await shipper.envelope(batch, detailed: false)
        let bytes = try Wire.encoder().encode(env).count
        #expect(CloudTransport.fitsCommand(bytes))
        #expect(env.call?.method == "log:append")
        // A single line bigger than the budget still goes (alone), so the queue never sticks.
        #expect(LogShipper.batch([LogLine(seq: 1, t: 0, level: .info, cat: .app, msg: String(repeating: "z", count: 2000))], maxBytes: 100).count == 1)
    }

    @Test func shipsInBatchesUntilAcknowledgedAndCatchesUpAfterAFailure() async {
        let store = LogStore(directory: nil)
        for i in 1...900 { store.append(.info, .voice, "line \(i) " + String(repeating: "v", count: 60)) }
        let shipper = LogShipper(store: store)
        let mac = LogMac()
        // The Mac is away: nothing is let go.
        await mac.set(up: false)
        #expect(await shipper.ship(route: .lan, detailed: false, force: true) { try await mac.call($0) } == 0)
        #expect(store.unsentCount == 900)
        // Back: everything goes, in order, each line once.
        await mac.set(up: true)
        #expect(await shipper.ship(route: .lan, detailed: false, force: true) { try await mac.call($0) } == 900)
        #expect(store.unsentCount == 0)
        #expect(await mac.kept == Array(1...900))
        #expect(await mac.batches > 1)
        // Throttled: on Connect a new line waits a minute unless forced (a meeting's end).
        store.append(.info, .meeting, "ended")
        let now = Date()
        _ = await shipper.ship(route: .cloud, detailed: false, force: true, now: now) { try await mac.call($0) }
        store.append(.info, .meeting, "one more")
        #expect(await !shipper.due(route: .cloud, now: now.addingTimeInterval(30)))
        #expect(await shipper.due(route: .cloud, now: now.addingTimeInterval(61)))
        #expect(await shipper.due(route: .lan, now: now.addingTimeInterval(6)))
    }

    @Test func linesHoldNoWordsUnlessDetailedLogsAreOn() {
        let words = "Make the hero image bigger please"
        let plain = PhoneLog.said(words, detailed: false)
        #expect(plain == "33 chars")
        #expect(!plain.contains("hero"))
        #expect(PhoneLog.said(words, detailed: true).contains("hero image"))
        // The setting is off by default.
        let key = PhoneLog.detailedKey
        let was = UserDefaults.standard.object(forKey: key)
        UserDefaults.standard.removeObject(forKey: key)
        #expect(PhoneLog.shared.detailed == false)
        if let was { UserDefaults.standard.set(was, forKey: key) }
    }

    @Test func linesCarryTheMeetingTheyAreIn() {
        let log = PhoneLog()
        log.store = LogStore(directory: nil)
        log.inMeeting(loop: "crumb", id: "p1234")
        let a = log.log(.info, .meeting, "joined")
        log.inMeeting(loop: nil, id: nil)
        let b = log.log(.info, .meeting, "left")
        #expect(a.loop == "crumb" && a.mtg == "p1234")
        #expect(b.loop == nil && b.mtg == nil)
    }
}

/// A Mac that keeps log lines by seq, as `PhoneLogSink` does.
actor LogMac {
    var up = true
    var kept: [Int] = []
    var batches = 0
    func set(up: Bool) { self.up = up }

    func call(_ env: PhoneEnvelope) async throws -> CallResult {
        guard up else { throw TransportError.unreachable("down") }
        guard let arg = env.call?.args.first, let b = try? arg.decode(LogShipper.Batch.self) else {
            return CallResult(for: env.id, ok: false, error: "bad")
        }
        batches += 1
        let last = kept.last ?? 0
        for l in b.lines where l.seq > last { kept.append(l.seq) }
        return CallResult(for: env.id, ok: true, result: try JSONValue.from(LogShipper.Ack(through: kept.last ?? 0, kept: b.lines.count)))
    }
}
