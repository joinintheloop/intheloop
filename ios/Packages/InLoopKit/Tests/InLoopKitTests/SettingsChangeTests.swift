import Foundation
import Testing
@testable import InLoopKit

/// The You tab (ADR-067): what each Settings write does, the edits outbox that holds them for a
/// sleeping Mac, and the fixture Mac that answers them in screenshots and the demo.
@Suite("Settings: the You tab's writes")
struct SettingsChangeTests {
    private func demo() throws -> SettingsSnapshot {
        let env = try fixture("demo/settings.json")
        guard case let .settings(s)? = env.snapshot?.content else { throw CancellationError() }
        return s
    }

    private func call(_ method: String, _ args: [JSONValue]) -> Call { Call(method: method, args: args) }

    @Test func memoriesForgetRestoreAndLeaveOut() throws {
        var s = try demo()
        let second = s.memories[1]
        #expect(s.apply(call(PhoneMethod.memoryChange, [["op": "forget", "id": .string(second.id)]])) == nil)
        #expect(!s.memories.contains { $0.id == second.id })
        // Undo puts it back in its place among its kind.
        #expect(s.apply(call(PhoneMethod.memoryChange, [["op": "restore", "memory": s.restoreArgument(second, position: 1)]])) == nil)
        #expect(s.memories[1].id == second.id)
        // Restoring twice doesn't make two.
        #expect(s.apply(call(PhoneMethod.memoryChange, [["op": "restore", "memory": s.restoreArgument(second, position: 1)]])) == nil)
        #expect(s.memories.filter { $0.id == second.id }.count == 1)
        #expect(s.apply(call(PhoneMethod.memoryChange, [["op": "edit", "id": "mem_1", "text": "Keep meetings short"]])) == nil)
        #expect(s.memories[0].text == "Keep meetings short")
        #expect(s.apply(call(PhoneMethod.memoryChange, [["op": "leave-out", "name": "crumb", "leftOut": true]])) == nil)
        #expect(s.loops.first { $0.name == "crumb" }?.leftOut == true)
        #expect(s.apply(call(PhoneMethod.memoryChange, [["op": "forget", "id": "gone"]])) != nil)
    }

    @Test func undoKeepsALearnedPreference() throws {
        let s = try demo()
        var m = s.memories[0]
        m.key = "meetingLength"
        m.value = "25"
        guard case let .object(o) = s.restoreArgument(m, position: 0) else { Issue.record("not an object"); return }
        #expect(o["key"] == .string("meetingLength"))
        #expect(o["value"] == .string("25"))
        // A memory without one sends neither.
        guard case let .object(plain) = s.restoreArgument(s.memories[1], position: nil) else { return }
        #expect(plain["key"] == nil && plain["value"] == nil)
    }

    @Test func voice() throws {
        var s = try demo()
        #expect(s.apply(call(PhoneMethod.voiceSet, [["speak": false, "claude": "bf_emma"]])) == nil)
        #expect(!s.voice.speak && s.voice.claude == "bf_emma")
        #expect(s.apply(call(PhoneMethod.voiceSet, [["claude": "robot"]])) != nil)
        #expect(s.voice.claude == "bf_emma")
    }

    /// ADR-076: who hosts is one of the Mac's choices, and an older Mac (no `hosts`) takes none.
    @Test func host() throws {
        var s = try demo()
        #expect(s.voice.host == "claude-haiku-5-5")
        #expect(s.apply(call(PhoneMethod.voiceSet, [["host": "claude-sonnet-5-5"]])) == nil)
        #expect(s.voice.host == "claude-sonnet-5-5")
        #expect(s.apply(call(PhoneMethod.voiceSet, [["host": "claude-nope"]])) != nil)
        s.voice.hosts = nil
        #expect(s.apply(call(PhoneMethod.voiceSet, [["host": "claude-haiku-5-5"]])) != nil)
    }

    @Test func editsOutboxTakesSettingsButNeverLiveCalls() async throws {
        let edits = Outbox(store: nil, accepts: PhoneMethod.parityQueueable)
        try await edits.enqueue(.call(PhoneMethod.voiceSet, [["speak": false]]))
        await #expect(throws: Outbox.EnqueueError.self) { try await edits.enqueue(.call(PhoneMethod.createLoop, ["x"])) }
        await #expect(throws: Outbox.EnqueueError.self) { try await edits.enqueue(.call(PhoneMethod.meetingSay, ["hi"])) }
        // The notes outbox still takes only notes, answers and saves.
        await #expect(throws: Outbox.EnqueueError.self) { try await Outbox(store: nil).enqueue(.call(PhoneMethod.voiceSet, [["speak": false]])) }
        #expect(await edits.items.count == 1)
    }

    @Test func withdrawOnlyTakesBackWhatHasntLeft() async throws {
        let edits = Outbox(store: nil, accepts: PhoneMethod.parityQueueable)
        let queued = try await edits.enqueue(.call(PhoneMethod.memoryChange, [["op": "forget", "id": "mem_1"]]))
        #expect(await edits.withdraw(queued.id))
        #expect(await edits.items.isEmpty)
        // Answered (or on its way): not taken back, so the screen sends a restore instead.
        let sent = try await edits.enqueue(.call(PhoneMethod.memoryChange, [["op": "forget", "id": "mem_2"]]))
        await edits.apply(CallResult(for: sent.id, ok: true))
        #expect(await !edits.withdraw(sent.id))
        #expect(await edits.items.count == 1)
    }

    @Test func fixtureMacChecksAboutMesRevision() async throws {
        let mac = FixtureTransport(directory: fixtures)
        guard case let .settings(before)? = try await mac.snapshot(.settings).snapshot?.content else { Issue.record("no settings"); return }
        let first = try await mac.call(.call(PhoneMethod.aboutMeSet, ["New words", .string(before.aboutMeRev)]))
        #expect(first.ok)
        // A second edit from the same (now old) revision is refused, as the Mac does.
        let stale = try await mac.call(.call(PhoneMethod.aboutMeSet, ["Other words", .string(before.aboutMeRev)]))
        #expect(!stale.ok && stale.error?.message.contains("changed on your Mac") == true)
        guard case let .settings(after)? = try await mac.snapshot(.settings).snapshot?.content else { return }
        #expect(after.aboutMe == "New words" && after.aboutMeRev == first.result?["aboutMeRev"]?.string)
        let hello = try await mac.call(.call(PhoneMethod.hello, [["name": "Pocket", "rev": 2]]))
        #expect(hello.result?["nickname"]?.string == "Pocket" && hello.result?["renamedOnMac"]?.bool == true)
    }
}
