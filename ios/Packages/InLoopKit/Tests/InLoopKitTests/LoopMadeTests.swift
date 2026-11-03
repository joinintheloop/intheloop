import Foundation
import Testing
@testable import InLoopKit

/// The owner, Nov 1: "I just tried to start a loop on mobile - then said 'not on this Mac'. After a
/// bit it appeared in loops list." Through Connect, Today's document is written at most once a
/// minute, so a loop made on the phone is missing from what the phone can read for that long.
/// The phone shows it from the Mac's answer meanwhile, and says "Not on this Mac" only when the Mac
/// has answered without it.
@Suite("A loop made on the phone")
struct LoopMadeTests {
    let t0 = Date(timeIntervalSince1970: 1_793_379_600)

    private func online() throws -> AppState {
        var s = AppState()
        reduce(&s, .connected(try #require(try fixture("hello.json").hello), at: t0))
        reduce(&s, .received(try fixture("snapshot-home.json"), at: t0))
        return s
    }

    private func summary(_ name: String, title: String = "Mia's 40th") -> LoopSummary {
        LoopSummary(name: name, title: title, status: "new")
    }

    @Test func showsAtOnceFromTheMacsAnswer() throws {
        var s = try online()
        #expect(s.loop("mia-40th") == nil)
        reduce(&s, .loopMade(summary("mia-40th"), at: t0.addingTimeInterval(5)))
        #expect(s.loop("mia-40th")?.title == "Mia's 40th")
        #expect(s.loopPage("mia-40th", fresh: true, openedAt: t0.addingTimeInterval(5)) == .ready(summary("mia-40th")))
        // In the lists too, and set up until its detail comes.
        #expect(s.loopsByNext.contains { $0.name == "mia-40th" })
        #expect(s.settingUp("mia-40th"))
        // Today's next snapshot from the Mac, still without it (Connect's minute): still shown.
        reduce(&s, .received(try fixture("snapshot-home.json"), at: t0.addingTimeInterval(20)))
        #expect(s.loop("mia-40th") != nil)
        #expect(s.loopsByNext.filter { $0.name == "mia-40th" }.count == 1)
    }

    @Test func todayTakesOverOnceItListsIt() throws {
        var s = try online()
        reduce(&s, .loopMade(summary("mia-40th"), at: t0))
        var home = try #require(try fixture("snapshot-home.json").snapshot)
        guard case var .home(h) = home.content else { Issue.record("not home"); return }
        var listed = summary("mia-40th", title: "Mia’s 40th birthday")
        listed.openTasks = 2
        h.loops.append(listed)
        home.content = .home(h)
        reduce(&s, .received(PhoneEnvelope(from: .mac, body: .snapshot(home)), at: t0.addingTimeInterval(60)))
        #expect(s.made.isEmpty)
        #expect(s.loop("mia-40th")?.title == "Mia’s 40th birthday")
        #expect(s.loopsByNext.filter { $0.name == "mia-40th" }.count == 1)
    }

    @Test func aCachedTodayNeitherListsNorDropsIt() throws {
        var s = try online()
        reduce(&s, .loopMade(summary("mia-40th"), at: t0))
        let cached = SnapshotCache.Entry(envelope: try fixture("snapshot-home.json"), receivedAt: t0.addingTimeInterval(1))
        reduce(&s, .restored(cached))
        #expect(s.made["mia-40th"] != nil)
    }

    @Test func aLoopTheMacNeverListsGoesAfterAWhile() throws {
        var s = try online()
        reduce(&s, .loopMade(summary("ghost"), at: t0))
        reduce(&s, .received(try fixture("snapshot-home.json"), at: t0.addingTimeInterval(11 * 60)))
        #expect(s.loop("ghost") == nil)
    }

    @Test func notOnThisMacOnlyOnceTheMacAnsweredWithoutIt() throws {
        var s = AppState()
        let opened = t0.addingTimeInterval(10)
        // Nothing from the Mac yet: arriving, never "missing".
        #expect(s.loopPage("nope", fresh: false, openedAt: opened) == .arriving)
        // A Today from before the page opened (the cache, or the Mac's last word): still arriving.
        reduce(&s, .restored(SnapshotCache.Entry(envelope: try fixture("snapshot-home.json"), receivedAt: t0)))
        #expect(s.loopPage("nope", fresh: false, openedAt: opened) == .arriving)
        // The Mac answers after the page opened, without it: missing.
        reduce(&s, .received(try fixture("snapshot-home.json"), at: opened.addingTimeInterval(1)))
        #expect(s.loopPage("nope", fresh: false, openedAt: opened) == .missing)
        // Just made, though, it may take Connect a minute: arriving for the grace, then missing.
        #expect(s.loopPage("nope", fresh: true, openedAt: opened) == .arriving)
        reduce(&s, .received(try fixture("snapshot-home.json"), at: opened.addingTimeInterval(AppState.madeGrace + 1)))
        #expect(s.loopPage("nope", fresh: true, openedAt: opened) == .missing)
        // A loop that is there is ready either way.
        #expect(s.loopPage("crumb", fresh: false, openedAt: opened) != .missing)
    }

    /// The fixture Mac can lag like Connect, so the app's fresh-loop path reproduces the bug.
    @Test func theFixtureMacCanLagLikeConnect() async throws {
        let mac = FixtureTransport(directory: fixtures, options: .init(snapshotLag: .seconds(30)))
        let made = try await mac.call(PhoneEnvelope.call(PhoneMethod.createLoop, ["mia-40th", ["title": "Mia's 40th"]]))
        #expect(made.ok)
        guard case let .home(h)? = try await mac.snapshot(.home).snapshot?.content else { Issue.record("no home"); return }
        #expect(!h.loops.contains { $0.name == "mia-40th" })
        await #expect(throws: TransportError.self) { try await mac.snapshot(.loop("mia-40th")) }
        // A live read (`phone:loop`) has it now, as the Mac's does.
        let live = try await mac.call(PhoneEnvelope.call(PhoneMethod.loop, ["mia-40th"]))
        #expect(try live.result?.decode(LoopSnapshot.self).loop.name == "mia-40th")
    }

    @Test func whetherTheFirstMeetingCanStartNow() throws {
        func today(caps: [String]? = nil, live: Bool) throws -> PhoneEnvelope {
            var home = try #require(try fixture("snapshot-home.json").snapshot)
            guard case var .home(h) = home.content else { throw CancellationError() }
            if let caps { h.mac.capabilities = caps }
            if !live { h.live = nil }
            home.content = .home(h)
            return PhoneEnvelope(from: .mac, body: .snapshot(home))
        }
        var s = AppState()
        #expect(s.meetingBlock(for: "mia-40th") == .macAway)
        reduce(&s, .connected(try #require(try fixture("hello.json").hello), at: t0))
        reduce(&s, .received(try today(live: false), at: t0))
        #expect(s.meetingBlock(for: "mia-40th") == nil)
        // A meeting on another loop is on, on the Mac (Today's live) or here: say which.
        reduce(&s, .received(try today(live: true), at: t0))
        #expect(s.meetingBlock(for: "mia-40th") == .busy(title: "Crumb and Co website"))
        #expect(s.meetingBlock(for: "crumb") == nil)
        reduce(&s, .closeMeeting)
        reduce(&s, .received(try today(live: false), at: t0))
        reduce(&s, .startingMeeting(project: "party", title: "Mia's party", at: t0))
        #expect(s.meetingBlock(for: "mia-40th") == .busy(title: "Mia's party"))
        reduce(&s, .closeMeeting)
        // An older Mac that doesn't run meetings for a phone.
        reduce(&s, .received(try today(caps: ["snapshots"], live: false), at: t0))
        #expect(s.meetingBlock(for: "mia-40th") == .macTooOld)
    }
}
