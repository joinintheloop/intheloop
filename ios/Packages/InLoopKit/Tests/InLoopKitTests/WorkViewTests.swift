import Foundation
import Testing
@testable import InLoopKit

/// Phase C of ADR-067: the work viewer's answers decode, a pin's anchor goes into `work:note`,
/// and the last view of a piece is kept for when the Mac sleeps.
@Suite("The work at phone width")
struct WorkViewTests {
    private func result<T: Decodable>(_ name: String, as: T.Type) throws -> T {
        try #require(try fixture(name).result?.result).decode(T.self)
    }

    private func store() -> FileStore {
        FileStore(directory: FileManager.default.temporaryDirectory.appending(path: "wv-\(UUID().uuidString)"))
    }

    @Test func viewAndPointDecode() throws {
        let call = try #require(try fixture("call-work-view.json").call)
        #expect(call.method == PhoneMethod.workView)
        let v = try result("result-work-view.json", as: WorkView.self)
        #expect(v.isDeck && v.page == 2 && v.pages == 6 && v.parts == 3)
        #expect(v.part.index == 1 && v.part.data != nil)
        let p = try result("result-work-point.json", as: WorkPoint.self)
        #expect(p.text == "Doors open at 7am")
        // The note a pin becomes carries the anchor exactly as the Mac answered it.
        let note = try #require(try fixture("call-note-pinned.json").call)
        #expect(note.method == PhoneMethod.workNote && note.args[2].string == p.anchor)
        // The shelf's thumbnail.
        guard case let .loop(l) = try #require(try fixture("snapshot-loop-detail.json").snapshot).content else {
            Issue.record("not a loop"); return
        }
        #expect(l.work.first?.thumbData != nil)
        #expect(l.work.last?.thumb == nil)
    }

    @Test func roughAnchorWithoutTheMac() throws {
        let a = WorkPoint.roughAnchor(path: "decks/pitch.slides.md", deck: true, page: 3, depth: 0.456)
        let o = try Wire.decoder.decode(JSONValue.self, from: Data(a.utf8))
        #expect(o["page"]?.string == "decks/pitch.slides.md#3")
        #expect(o["scroll"]?.number == 0.46)
        #expect(o["pinned"]?.bool == false)
        let page = try Wire.decoder.decode(JSONValue.self, from: Data(WorkPoint.roughAnchor(path: "index.html", deck: false, page: 2, depth: 2).utf8))
        #expect(page["page"]?.string == "index.html" && page["scroll"]?.number == 1)
    }

    @Test func keepsTheLastViewAndReplacesAnOlderVersion() throws {
        let cache = WorkViewCache(store: store())
        defer { cache.clear() }
        var v = try result("result-work-view.json", as: WorkView.self)
        cache.save(v, project: "crumb")
        var r = try #require(cache.record(project: "crumb", path: v.path))
        #expect(r.pages == 6 && r.pageInfo[2]?.parts == 3 && !r.complete(2))
        for i in [0, 2] { v.part.index = i; cache.save(v, project: "crumb") }
        r = try #require(cache.record(project: "crumb", path: v.path))
        #expect(r.complete(2))
        #expect(cache.part(project: "crumb", path: v.path, page: 2, index: 1) != nil)
        // The Wi-Fi's one part for the same page: the page starts again, cut its new way.
        var lan = v; lan.parts = 1; lan.part.index = 0
        cache.save(lan, project: "crumb")
        r = try #require(cache.record(project: "crumb", path: v.path))
        #expect(r.complete(2) && r.pageInfo[2]?.parts == 1)
        #expect(cache.part(project: "crumb", path: v.path, page: 2, index: 2) == nil)
        // A new version drops the old pictures.
        var newer = v; newer.version = "new"; newer.page = 1
        cache.save(newer, project: "crumb")
        r = try #require(cache.record(project: "crumb", path: v.path))
        #expect(r.version == "new" && r.pageInfo[2] == nil)
        #expect(cache.part(project: "crumb", path: v.path, page: 2, index: 0) == nil)
    }

    @Test func keepsTheTwelveNewestPieces() throws {
        let cache = WorkViewCache(store: store())
        defer { cache.clear() }
        var v = try result("result-work-view.json", as: WorkView.self)
        for i in 0..<14 { v.path = "p\(i).html"; cache.save(v, project: "crumb") }
        #expect(cache.record(project: "crumb", path: "p0.html") == nil)
        #expect(cache.record(project: "crumb", path: "p1.html") == nil)
        #expect(cache.record(project: "crumb", path: "p13.html") != nil)
    }

    @Test func theFixtureMacShowsTheDemoWork() async throws {
        let mac = FixtureTransport(directory: fixtures)
        let r = try await mac.call(.call(PhoneMethod.workView, ["crumb", "decks/pitch.slides.md", ["page": 2]]))
        let v = try #require(try r.result?.decode(WorkView.self))
        #expect(v.isDeck && v.page == 2 && v.pages == 6 && v.part.data != nil)
        // A tap on the slide's first bullet names it, as the Mac's work:point does.
        let p = try await mac.call(.call(PhoneMethod.workPoint, ["crumb", "decks/pitch.slides.md", .string(v.version), 2, 120, 380]))
        let point = try #require(try p.result?.decode(WorkPoint.self))
        #expect(point.anchor.contains("pitch.slides.md#2"))
        let stale = try await mac.call(.call(PhoneMethod.workPoint, ["crumb", "decks/pitch.slides.md", "old", 2, 120, 380]))
        #expect(!stale.ok)
    }

    @Test func aPinnedNoteReadsAsItsWordsInTheOutbox() async throws {
        let box = Outbox(store: scratchStore())
        let anchor = WorkPoint.roughAnchor(path: "index.html", deck: false, page: 1, depth: 0.3)
        let item = try await box.enqueue(.call(PhoneMethod.workNote, ["crumb", "Bigger button", .string(anchor)]))
        #expect(item.text == "Bigger button" && item.project == "crumb" && item.pointed)
        let plain = try await box.enqueue(.call(PhoneMethod.workNote, ["crumb", "Warmer"]))
        #expect(plain.text == "Warmer" && !plain.pointed)
    }

    @Test func piecesWhoseNamesLookAlikeKeepTheirOwnPictures() throws {
        let cache = WorkViewCache(store: store())
        defer { cache.clear() }
        var v = try result("result-work-view.json", as: WorkView.self)
        v.path = "docs/story.md"; cache.save(v, project: "crumb")
        v.path = "docs_story.md"; v.version = "other"; cache.save(v, project: "crumb")
        #expect(cache.record(project: "crumb", path: "docs/story.md")?.version == "9c41e0b2d7a35f18")
        #expect(cache.record(project: "crumb", path: "docs_story.md")?.version == "other")
    }
}
