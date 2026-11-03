import Foundation
import Testing
@testable import InLoopKit

/// ADR-084: the work library's answer decodes, and the phone's own search over a shelf (and over
/// what it kept of every loop) matches the Mac's words.
@Suite("The work library")
struct WorkLibraryTests {
    private func piece(_ path: String, _ kind: String, _ title: String, _ at: String) -> WorkPiece {
        WorkPiece(path: path, kind: kind, title: title, updatedAt: at)
    }

    @Test func libraryDecodes() throws {
        let call = try #require(try fixture("call-work-library.json").call)
        #expect(call.method == PhoneMethod.workLibrary)
        #expect(call.args.first?["query"]?.string == "pitch")
        let r = try #require(try fixture("result-work-library.json").result?.result).decode(WorkLibraryResult.self)
        #expect(r.total == 2 && r.items.count == 2)
        let deck = try #require(r.items.first)
        #expect(deck.isNew && deck.kind == "slides" && deck.count == 6 && deck.snippet == nil)
        #expect(deck.id == "crumb/decks/pitch.slides.md")
        #expect(deck.piece.path == "decks/pitch.slides.md" && deck.piece.thumb == nil)
        #expect(r.items.last?.snippet?.contains("pitch the tent") == true)
        #expect(r.items.last?.projectTitle == "Mia\u{2019}s 40th")
    }

    @Test func wordsFoldAndTrim() {
        #expect(WorkSearch.words("  Café  \"Pitch,\" ") == ["cafe", "pitch"])
        #expect(WorkSearch.words("a b c d e f g h i j").count == 8)
        #expect(WorkSearch.words("   ").isEmpty)
    }

    @Test func filtersAShelfByTitleKindAndLoop() {
        let shelf = [
            piece("index.html", "page", "Crumb and Co", "2026-10-31T09:00:00.000Z"),
            piece("decks/pitch.slides.md", "slides", "Investor pitch", "2026-10-31T10:00:00.000Z"),
            piece("logo.svg", "image", "Mark, three directions", "2026-10-31T11:00:00.000Z"),
            piece("budget.csv", "sheet", "Budget", "2026-10-30T11:00:00.000Z"),
        ]
        #expect(WorkSearch.filter(shelf, query: "").map(\.path) == shelf.map(\.path))
        #expect(WorkSearch.filter(shelf, query: "pitch").map(\.path) == ["decks/pitch.slides.md"])
        #expect(WorkSearch.filter(shelf, query: "powerpoint").map(\.path) == ["decks/pitch.slides.md"])
        #expect(WorkSearch.filter(shelf, query: "logo").map(\.path) == ["logo.svg"])
        #expect(WorkSearch.filter(shelf, query: "spreadsheet").map(\.path) == ["budget.csv"])
        #expect(WorkSearch.filter(shelf, query: "pitch nothing").isEmpty)
        // A title match ranks above the loop's name.
        #expect(WorkSearch.filter(shelf, query: "crumb", loop: "Crumb bakery").first?.path == "index.html")
    }

    @Test func newSinceTheLastMeeting() {
        #expect(WorkSearch.isNew("2026-10-31T10:00:00.000Z", since: "2026-10-31T09:00:00.000Z"))
        #expect(!WorkSearch.isNew("2026-10-31T08:00:00.000Z", since: "2026-10-31T09:00:00.000Z"))
        #expect(WorkSearch.isNew("2026-10-31T08:00:00.000Z", since: nil))
    }

    @Test func searchesWhatThePhoneKeptAcrossLoops() throws {
        let home = try #require(try fixture("snapshot-loop.json").snapshot)
        guard case let .loop(l) = home.content else { Issue.record("not a loop"); return }
        var party = l.loop
        party.name = "party"; party.title = "Mia\u{2019}s 40th"; party.lastMeeting = nil
        let pairs: [(LoopSummary, [WorkPiece])] = [
            (l.loop, l.work),
            (party, [piece("plan.md", "doc", "The plan for the day", "2026-10-29T10:00:00.000Z")]),
        ]
        let all = WorkSearch.local(pairs, query: "")
        #expect(all.total == l.work.count + 1)
        // Nothing held in the party loop yet: its plan is new, and new comes first.
        #expect(all.items.first?.project == "party" && all.items.first?.isNew == true)
        let mia = WorkSearch.local(pairs, query: "mia")
        #expect(mia.items.map(\.path) == ["plan.md"])
        #expect(WorkSearch.local(pairs, query: "", limit: 1).items.count == 1)
    }

    @Test func theDemoMacAnswersTheLibrary() async throws {
        let mac = FixtureTransport(directory: fixtures)
        let r = try await mac.call(.call(PhoneMethod.workLibrary, [["query": "deck"]]))
        #expect(r.ok)
        let found = try #require(r.result).decode(WorkLibraryResult.self)
        #expect(!found.items.isEmpty && found.items.allSatisfy { $0.kind == "slides" })
    }
}
