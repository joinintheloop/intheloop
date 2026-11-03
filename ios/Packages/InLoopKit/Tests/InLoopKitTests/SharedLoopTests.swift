import Foundation
import Testing
@testable import InLoopKit

/// Shared loops (ADR-091, a beta): the phone reads the Mac's additive `sharedLoops` switch and
/// each loop's `shared` (who's in it, someone meeting or building on another Mac, the "done on
/// Sam's Mac" card), does without them from an older Mac, and the fixture Mac drops the card on
/// Dismiss as a real one does.
@Suite("Shared loops")
struct SharedLoopTests {
    private func home(_ name: String) throws -> HomeSnapshot {
        guard case let .home(h)? = try fixture(name).snapshot?.content else { throw NotToday(file: name) }
        return h
    }

    private struct NotToday: Error { let file: String }

    @Test func theSharedHomeDecodesEveryState() throws {
        let h = try home("snapshot-home-shared.json")
        #expect(h.sharedLoops == true)
        #expect(h.mac.capabilities?.contains("shared") == true)

        let crumb = try #require(h.loops.first { $0.name == "crumb" }?.shared)
        #expect(crumb.repo == "jack/crumb")
        #expect(crumb.members.map(\.name) == ["Jack", "Sam"])
        #expect(crumb.members[0].isYou && !crumb.members[1].isYou)
        #expect(crumb.others.map(\.id) == ["sam"])
        #expect(crumb.others[0].initial == "S" && crumb.others[0].rgb != nil)
        let card = try #require(crumb.elsewhere)
        #expect(card.finished)
        #expect(card.person.name == "Sam" && card.mac == "Sam's MacBook Air")
        #expect(card.headline == "Sam's Mac finished the work from Tuesday's meeting")
        #expect(card.summary == "3 pages changed, a logo, the plan updated")
        #expect(card.built.count == 3 && card.decisions == ["Launch Friday", "Keep the drawn emblem"])
        #expect(card.work.contains("logo.svg"))
        #expect(card.meetingAt != nil)
        #expect(crumb.sync.kind == .ok && !crumb.paused)

        let party = try #require(h.loops.first { $0.name == "party" }?.shared)
        #expect(party.meeting?.person.name == "Sam")
        #expect(party.building == nil && party.elsewhere == nil)

        // A field the phone doesn't know yet (`aFutureField`) is ignored.
        let investors = try #require(h.loops.first { $0.name == "investors" }?.shared)
        #expect(investors.building?.quiet == true)
        #expect(investors.building?.mac == "Sam's MacBook Air")
        #expect(investors.isQueued)
        #expect(investors.sync.kind == .offline && investors.sync.note != nil)
    }

    @Test func anOlderMacSendsNeitherAndTheBetaReadsAsOff() throws {
        let h = try home("snapshot-home.json")
        #expect(h.sharedLoops == nil)
        #expect(h.loops.allSatisfy { $0.shared == nil })
    }

    @Test func aPausedSharedLoopSaysOnlyThatSyncIsOff() throws {
        let h = try home("snapshot-home-shared-paused.json")
        #expect(h.sharedLoops != true)
        let s = try #require(h.loops.first?.shared)
        #expect(s.paused)
        #expect(s.elsewhere == nil && s.meeting == nil && s.building == nil)
    }

    @Test func aNewerSyncStateReadsAsOk() throws {
        let s = try Wire.decoder.decode(SharedLoop.self, from: Data("""
        {"repo":"a/b","members":[],"sync":{"state":"teleporting"}}
        """.utf8))
        #expect(s.sync.kind == .ok)
        #expect(s.sync.state == "teleporting")
        #expect(SharedLoop.Sync(state: "signed-out").kind == .signedOut)
    }

    @Test func catchUpAndDismissAreSentAsTheMacReadsThem() throws {
        let start = try #require(try fixture("call-meeting-catch-up.json").call)
        #expect(start.method == PhoneMethod.meetingStart)
        #expect(start.args.first?.string == "crumb")
        #expect(start.args.dropFirst().first == .null)
        #expect(start.args.dropFirst(2).first?["kind"]?.string == "catch-up")
        let seen = try #require(try fixture("call-sharing-seen.json").call)
        #expect(seen.method == PhoneMethod.sharingSeen)
        #expect(seen.args == [.string("crumb")])
    }

    @Test func theDemoHasASharedLoopWithItsCard() throws {
        let data = try Data(contentsOf: fixtures.appending(path: "demo/home.json"))
        let env = try Wire.decoder.decode(PhoneEnvelope.self, from: data)
        guard case let .home(h)? = env.snapshot?.content else { Issue.record("not Today"); return }
        #expect(h.sharedLoops == true)
        #expect(h.mac.capabilities?.contains("shared") == true)
        #expect(h.loops.contains { $0.shared?.elsewhere != nil })
    }

    @Test func theFixtureMacDropsTheCardOnDismiss() async throws {
        let t = FixtureTransport(directory: fixtures)
        func shared() async throws -> LoopSummary? {
            guard case let .home(h)? = try await t.snapshot(.home).snapshot?.content else { return nil }
            return h.loops.first { $0.shared?.elsewhere != nil }
        }
        let loop = try #require(try await shared())
        let got = try await t.call(.call(PhoneMethod.sharingSeen, [.string(loop.name)]))
        #expect(got.ok)
        #expect(try await shared() == nil)
    }
}
