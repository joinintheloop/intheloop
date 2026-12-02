import Foundation
import Testing
@testable import InLoopKit

/// ADR-067: every new fixture decodes into its model, the reducer keeps each snapshot, the cache
/// keys them apart, and the nickname behaves.
@Suite("Parity: the phone does everything the Mac does")
struct ParityTests {
    private func snapshot(_ name: String) throws -> Snapshot {
        try #require(try fixture(name).snapshot)
    }

    @Test func loopDetail() throws {
        let s = try snapshot("snapshot-loop-detail.json")
        guard case let .loop(l) = s.content else { Issue.record("not a loop"); return }
        #expect(l.loop.role == "employee")
        let charter = try #require(l.charter)
        #expect(charter.role == "employee" && charter.roleChosen)
        #expect(charter.parts.map(\.field) == ["what", "done"])
        #expect(charter.startedFrom?.kind == "starting-point")
        #expect(l.plan?.phases.first?.tasks.filter(\.isDone).count == 1)
        #expect(l.standard?.contains("What good looks like") == true)
        #expect(l.decisions?.first?.meeting == "mtg_2026_10_28_crumb")
        #expect(l.feedback?.map(\.state) == ["queued", "done"])
        #expect(l.exports?.first?.app == "Google Sheets")
        // An older loop snapshot, without any of it, still reads.
        guard case let .loop(old) = try snapshot("snapshot-loop.json").content else { return }
        #expect(old.charter == nil && old.plan == nil)
    }

    @Test func moodboards() throws {
        let s = try snapshot("snapshot-moodboards.json")
        #expect(s.request == .moodboards)
        guard case let .moodboards(m) = s.content else { Issue.record("not moodboards"); return }
        #expect(m.boards.first?.key == nil)
        #expect(m.boards.first?.coverData != nil)
        #expect(m.boards.last?.parent == "crumb")
        #expect(m.inbox.waiting.first?.from == "share")
        #expect(m.inbox.filed.first?.board == "crumb")
        #expect(m.inbox.filed.first?.wasMoved == false)
    }

    /// A filing moved to "Everything you like" comes as `movedTo: null`: still moved (Codex review).
    @Test func inboxMoveToTheAccount() throws {
        func item(_ json: String) throws -> MoodInboxItem {
            try JSONDecoder().decode(MoodInboxItem.self, from: Data(json.utf8))
        }
        let base = #""id":"mb_1","kind":"image","from":"phone","board":"crumb","by":"claude""#
        let toAccount = try item("{\(base),\"movedTo\":null}")
        #expect(toAccount.wasMoved && toAccount.movedTo == nil)
        let toLoop = try item("{\(base),\"movedTo\":\"party\"}")
        #expect(toLoop.wasMoved && toLoop.movedTo == "party")
        let notMoved = try item("{\(base)}")
        #expect(!notMoved.wasMoved)
        // Encoding keeps the difference, so the cache doesn't lose it.
        let again = try JSONDecoder().decode(MoodInboxItem.self, from: JSONEncoder().encode(toAccount))
        #expect(again.wasMoved && again.movedTo == nil)
    }

    @Test func board() throws {
        let s = try snapshot("snapshot-board.json")
        #expect(s.board == "crumb")
        #expect(s.request == .board("crumb"))
        guard case let .board(b) = s.content else { Issue.record("not a board"); return }
        #expect(b.pins.count == 5)
        #expect(b.pins[0].thumbData != nil)
        #expect(b.pins[1].hasPicture && b.pins[1].thumb == nil)
        #expect(b.pins.first { $0.kind == "link" }?.linkKind == "place")
        #expect(b.summary?.palette.count == 3)
        #expect(b.inherits.first?.key == nil)
    }

    @Test func catalogAndSettings() throws {
        guard case let .catalog(c) = try snapshot("snapshot-catalog.json").content else { Issue.record("catalog"); return }
        #expect(c.starters.first?.isFromScratch == true)
        #expect(c.starters.last?.role?.id == "employee")
        #expect(c.choices.roles.first?.step == "day")
        #expect(c.featured.first?.reviewed.by == "In the Loop")
        guard case let .settings(x) = try snapshot("snapshot-settings.json").content else { Issue.record("settings"); return }
        #expect(x.aboutMeRev.count == 16)
        #expect(x.phones.first?.renamed == true)
        #expect(x.phones.first?.nickname == "Jack’s iPhone")
        #expect(x.voice.voices.first?.id == "af_heart")
        // ADR-111: the words the person corrected, for this phone's own voice.
        #expect(x.voice.says == [SayAs(word: "Julianne", like: "Julian")])
        #expect(x.connect.on)
    }

    @Test func demoCatalogDecodes() async throws {
        // The demo's catalog (made from the real templates) is what New loop shows in fixture runs.
        let t = FixtureTransport(directory: fixtures)
        let env = try await t.snapshot(.catalog)
        guard case let .catalog(c)? = env.snapshot?.content else { Issue.record("catalog"); return }
        #expect(c.starters.count > 5 && c.choices.roles.count == 6)
    }

    @Test func resultsAndCalls() throws {
        let hello = try #require(try fixture("call-hello.json").call)
        #expect(hello.method == PhoneMethod.hello)
        let intro = try hello.args[0].decode(PhoneIntro.self)
        #expect(intro.rev == 3)
        let w = try #require(try fixture("result-hello.json").result?.result).decode(PhoneWelcome.self)
        #expect(w.renamedOnMac && w.name == "Kitchen phone")
        let pin = try #require(try fixture("result-pin.json").result?.result).decode(PinPicture.self)
        #expect(pin.data != nil)
        let ptr = try #require(try fixture("result-snapshot-pointer.json").result?.result).decode(SnapshotPointer.self)
        #expect(ptr.snapshot.name == "board" && ptr.snapshot.board == "crumb")
        let review = try #require(try fixture("result-starting-review.json").result?.result)
            .decode(PhoneStartingReview.self)
        #expect(review.kept.work == ["index.html", "menu.html"])
        #expect(review.warnings.first?.level == "note")
        #expect(review.removed?.first?.paths.first == "scripts/deploy.sh")
        for name in ["call-projects-create", "call-charter-set", "call-moodboard-add", "call-moodboard-change", "call-brain-set"] {
            #expect(try fixture("\(name).json").call != nil, "\(name)")
        }
        #expect(try fixture("call-moodboard-change.json").call?.args[1]["to"] == .null)
    }

    @Test func reducerKeepsEachSnapshotAndCacheKeysThemApart() throws {
        var state = AppState()
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        for name in ["snapshot-moodboards", "snapshot-board", "snapshot-catalog", "snapshot-settings", "snapshot-home"] {
            reduce(&state, .received(try fixture("\(name).json"), at: at))
        }
        #expect(state.moodboards != nil && state.catalog != nil && state.settings != nil)
        #expect(state.board("crumb")?.title == "Crumb and Co website")
        #expect(state.board(nil) == nil)
        #expect(state.capabilities?.contains("moodboards") == true)
        // The list says the account's board changed; the phone has none, so it's stale too.
        #expect(state.boardIsStale(nil))
        #expect(!state.boardIsStale("crumb"))
        // A cached copy never replaces a newer one.
        let older = SnapshotCache.Entry(envelope: try fixture("snapshot-board.json"), receivedAt: at.addingTimeInterval(-60))
        reduce(&state, .restored(older))
        #expect(state.boards["crumb"]?.receivedAt == at)

        let keys = try ["snapshot-board", "snapshot-moodboards", "snapshot-catalog", "snapshot-settings", "snapshot-loop", "snapshot-home"]
            .map { SnapshotCache.key(try snapshot("\($0).json")) }
        #expect(keys == ["board-crumb", "moodboards", "catalog", "settings", "loop-crumb", "home"])
        #expect(SnapshotRequest.board(nil).key == "board-_account")
        #expect(SnapshotRequest.board(nil).bridgePath == "board/_account")
        // A loop called "account" is its own board.
        #expect(SnapshotRequest.board("account").bridgePath == "board/account")
    }

    @Test func welcomeIsKept() throws {
        var state = AppState()
        let w = try #require(try fixture("result-hello.json").result?.result).decode(PhoneWelcome.self)
        reduce(&state, .welcomed(w))
        #expect(state.welcome?.nickname == "Jack’s iPhone")
    }

    @Test func nickname() throws {
        #expect(DeviceNickname().name == "iPhone")
        let n = DeviceNickname().renamed("  Jack’s\n  phone\u{7}  ")
        #expect(n.name == "Jack’s phone" && n.rev == 1)
        #expect(n.renamed("").name == "iPhone")
        #expect(n.renamed(String(repeating: "x", count: 90)).name.count == 40)
        #expect(n.intro(app: "1.0").rev == 1)
        let dir = FileManager.default.temporaryDirectory.appending(path: "nick-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = FileStore(directory: dir)
        #expect(DeviceNickname.load(from: store) == DeviceNickname())
        try n.save(to: store)
        #expect(DeviceNickname.load(from: store) == n)
    }

    @Test func editsWaitInTheirOutboxAndLiveCallsDoNot() async throws {
        // SettingsEdits' outbox: the edits, never a live call.
        let box = Outbox(store: nil, accepts: PhoneMethod.parityQueueable)
        let edit = PhoneEnvelope.call(PhoneMethod.aboutMeSet, ["Hi.", "3f1a9c0e7b2d4a6f"])
        _ = try await box.enqueue(edit)
        #expect(await box.items.count == 1)
        await #expect(throws: Outbox.EnqueueError.self) {
            try await box.enqueue(.call(PhoneMethod.createLoop, ["x", [:]]))
        }
        // Through Connect they may wait in the relay for a sleeping Mac, like notes.
        #expect(PhoneMethod.durable.isSuperset(of: PhoneMethod.parityQueueable))
        #expect(PhoneMethod.durable.contains(PhoneMethod.hello))
        #expect(PhoneMethod.durable.isDisjoint(with: PhoneMethod.liveOnly))
    }

    @Test func aSubLoopsBoardIsStaleWhenItsLoopsPinsChange() throws {
        var state = AppState()
        let at = Date(timeIntervalSince1970: 1_793_400_000) // 2026-10-31, before the fixtures' times
        reduce(&state, .received(try fixture("snapshot-moodboards.json"), at: at))
        var board = try #require(try fixture("snapshot-board.json").snapshot)
        board.board = "crumb-menu"
        reduce(&state, .received(PhoneEnvelope(from: .mac, body: .snapshot(board)), at: at))
        // Its own list entry has no updatedAt; its loop's ("crumb") is later than `at`.
        #expect(state.boardIsStale("crumb-menu"))
    }

    @Test func liveOnlyCallsNeverQueue() {
        #expect(PhoneMethod.liveOnly.isDisjoint(with: PhoneMethod.queueable))
        #expect(PhoneMethod.liveOnly.isDisjoint(with: PhoneMethod.parityQueueable))
        #expect(PhoneMethod.liveOnly.contains(PhoneMethod.createLoop))
    }
}
