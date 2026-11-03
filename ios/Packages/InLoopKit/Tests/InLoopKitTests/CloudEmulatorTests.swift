import Foundation
import Testing
@testable import InLoopKit

/// The phone's half of `scripts/ios-connect-e2e.ts`: the real `CloudTransport`, `Session` and
/// `Outbox` against Firestore and Auth (the emulators, or once the real project) with the real
/// Mac on the other side. Runs only when that script started it (`INLOOP_CONNECT_E2E`).
@Suite("Connect end to end", .enabled(if: ProcessInfo.processInfo.environment["INLOOP_CONNECT_E2E"] != nil))
struct CloudEmulatorTests {
    let env = ProcessInfo.processInfo.environment
    var turns: URL { URL(fileURLWithPath: env["INLOOP_CONNECT_E2E"]!) }

    var project: FirebaseProject {
        if env["INLOOP_E2E_LIVE"] == "1" {
            // The app's own GoogleService-Info.plist, from the repo.
            let plist = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
                .appending(path: "../../../../Resources/GoogleService-Info.plist").standardized
            return FirebaseProject(plist: plist)!
        }
        return FirebaseProject.emulators(env)!
    }

    func turn(_ name: String) throws {
        try Data(String(Date().timeIntervalSince1970).utf8).write(to: turns.appending(path: name))
    }

    func until(_ name: String, seconds: Double = 120) async throws {
        let end = Date().addingTimeInterval(seconds)
        while !FileManager.default.fileExists(atPath: turns.appending(path: name).path) {
            if Date() > end { Issue.record("the Mac never got to \(name)"); throw CancellationError() }
            try await Task.sleep(for: .milliseconds(200))
        }
    }

    /// A Wi-Fi Mac that isn't there: the session has to fall back to Connect.
    struct NoLAN: MacTransport {
        func hello() async throws -> Hello { throw TransportError.unreachable("not on this Wi-Fi") }
        func call(_ envelope: PhoneEnvelope) async throws -> CallResult { throw TransportError.unreachable("no") }
        func events() -> AsyncThrowingStream<PhoneEnvelope, Error> { AsyncThrowingStream { $0.finish() } }
        func snapshot(_ request: SnapshotRequest) async throws -> PhoneEnvelope { throw TransportError.unreachable("no") }
    }

    @Test func pairApproveReadQueueAndFollow() async throws {
        let link = try String(contentsOf: turns.appending(path: "link"), encoding: .utf8)
        let parsed = try #require(Pairing.parse(link))
        let invite = try #require(parsed.invite, "the link carries Connect's invite")
        #expect(parsed.pairing.extra.isEmpty, "the pairing key never lands in the pairing file")

        // Claim and wait for the person at the Mac.
        let vaults = ConnectVaults.memory()
        let cloud = try await CloudTransport.claim(invite, label: "E2E iPhone", project: project, vaults: vaults)
        var pace = CloudTransport.Pace()
        pace.meeting = .milliseconds(500)
        pace.idle = .seconds(1)
        pace.presence = 5
        pace.home = 1 // exercises the revision-only read
        await cloud.setPace(pace)
        try await cloud.waitForApproval(poll: .milliseconds(500))
        #expect(await cloud.isApproved)
        #expect(await cloud.macName == "Scratch Mac")
        #expect(vaults.membership.load()?.spaceKeys.count == 1, "the space key is kept")

        // Away from home: no Wi-Fi Mac, so the session uses Connect.
        let session = Session(lan: NoLAN(), cloud: cloud, lanTimeout: .milliseconds(300))
        var hello: Hello?
        for _ in 0..<40 where hello == nil {
            hello = try? await session.hello()
            if hello == nil { try await Task.sleep(for: .milliseconds(500)) }
        }
        #expect(hello?.mac == "Scratch Mac")
        #expect(await session.route == .cloud)

        // Today, then a loop by its opaque id.
        var home: PhoneEnvelope?
        for _ in 0..<40 where home == nil {
            home = try? await session.snapshot(.home)
            if home == nil { try await Task.sleep(for: .milliseconds(500)) }
        }
        guard case let .home(today)? = home?.snapshot?.content else { Issue.record("no Today"); return }
        let name = env["INLOOP_E2E_PROJECT"] ?? "crumb"
        #expect(today.loops.contains { $0.name == name && $0.cloudId != nil })
        var loop: PhoneEnvelope?
        for _ in 0..<40 where loop == nil {
            loop = try? await session.snapshot(.loop(name))
            if loop == nil { try await Task.sleep(for: .milliseconds(500)) }
        }
        guard case let .loop(detail)? = loop?.snapshot?.content else { Issue.record("no loop"); return }
        #expect(detail.loop.name == name)
        try turn("ready-for-stop")

        // The Mac falls asleep: the session says so, and the relay still reads.
        try await until("mac-stopped")
        await #expect(throws: TransportError.self) { try await session.hello() }
        #expect(await session.relayOnly)
        let again = try await session.snapshot(.home)
        #expect(again.snapshot != nil, "Today still reads from the relay while the Mac sleeps")

        // A note while it sleeps: delivered to the relay, not applied.
        let note = env["INLOOP_E2E_NOTE"] ?? "a note"
        let box = Outbox(store: nil)
        let item = try await box.enqueue(.call(PhoneMethod.workNote, [.string(name), .string(note)]))
        _ = await box.drain(via: session, ignoreBackoff: true)
        let queued = await box.items.first { $0.id == item.id }
        #expect(queued?.state == .waiting && queued?.relayed == true, "the note waits in the relay")
        try turn("note-queued")

        // The Mac wakes and drains its mailbox: the outbox sees the receipt.
        try await until("mac-started")
        var sent: OutboxItem?
        for _ in 0..<60 {
            _ = await box.drain(via: session, ignoreBackoff: false)
            sent = await box.items.first { $0.id == item.id }
            if sent?.state == .sent { break }
            // The outbox looks again after its backoff (2 s, 4 s, …).
            try await Task.sleep(for: .milliseconds(700))
        }
        #expect(sent?.state == .sent, "receipt shown as sent")
        // Asking again with the same id only finds the answer: the Mac never applies it twice.
        let resend = try await cloud.call(item.envelope)
        #expect(resend.ok && resend.for == item.id)

        // A meeting on the Mac: followed through its last batch, the one that says it ended.
        _ = try await session.hello()
        #expect(await session.route == .cloud)
        let events = cloud.events()
        try turn("listening")
        var sawHost = false, sawEnd = false
        let deadline = Date().addingTimeInterval(45)
        for try await env in events {
            for e in env.events?.events ?? [] {
                if case let .host(text) = e.kind, text.contains("scratch Mac") { sawHost = true }
                if case .meetingEnded = e.kind { sawEnd = true }
            }
            if (sawHost && sawEnd) || Date() > deadline { break }
        }
        #expect(sawHost, "the meeting's line came through")
        #expect(sawEnd, "followed through meeting-ended")

        // Unpair: the anonymous account is deleted, the keys wiped.
        let ops = await (cloud.client.reads, cloud.client.writes)
        print("[phone] Firestore operations: \(ops.0) reads, \(ops.1) writes")
        await cloud.forget()
        #expect(vaults.membership.load() == nil && vaults.identity.load() == nil)
        try turn("done")
    }
}
