import Foundation
import Testing
@testable import InLoopKit

/// Each loop's picture (ADR-080): the phone reads the Mac's additive `visual` field (and does
/// without it from an older Mac), decodes the picture sheet, sends its changes, draws the same
/// pattern as the Mac from the same name, and the fixture Mac changes the picture as a real one.
@Suite("Loop pictures")
struct VisualTests {
    private let decoder = Wire.decoder

    @Test func aLoopSummaryReadsWithAndWithoutItsPicture() throws {
        let with = """
        {"name":"crumb","title":"Crumb","goal":"","status":"ready","openTasks":0,"doneTasks":0,"workCount":0,"changes":0,
         "visual":{"version":"3-abc","color":"#3b2a1e","kind":"drawn","source":"claude","locked":false,
                   "jpeg":"data:image/jpeg;base64,/9j/","idea":"A loaf","later":"ignored"}}
        """
        let loop = try decoder.decode(LoopSummary.self, from: Data(with.utf8))
        let v = try #require(loop.visual)
        #expect(v.pictureKind == .drawn)
        #expect(v.imageData == Data([0xff, 0xd8, 0xff]))
        #expect(v.rgb?.r == Double(0x3b) / 255)
        #expect(!v.byYou && !v.isDrawing)

        let old = """
        {"name":"crumb","title":"Crumb","goal":"","status":"ready","openTasks":0,"doneTasks":0,"workCount":0,"changes":0}
        """
        #expect(try decoder.decode(LoopSummary.self, from: Data(old.utf8)).visual == nil)
    }

    @Test func aNewerKindReadsAsOtherAndShowsThePattern() throws {
        let v = try decoder.decode(LoopVisual.self, from: Data("""
        {"version":"1","color":"#2f6f62","kind":"hologram","source":"you","locked":true,"emoji":"🍞"}
        """.utf8))
        #expect(v.pictureKind == .other)
        #expect(v.imageData == nil)
        #expect(v.byYou && v.emoji == "🍞")
    }

    @Test func thePictureSheetDecodes() throws {
        let json = """
        {"project":"crumb","current":{"version":"1","color":"#3b2a1e","kind":"drawn","source":"claude","locked":false,"drawing":true},
         "variants":[{"id":"a","idea":"A loaf","chosen":true},{"id":"b","idea":"A whisk","jpeg":"data:image/jpeg;base64,AAAA","chosen":false}],
         "colors":[{"id":"pine","name":"Pine","hex":"#2f6f62"}],"colorId":"","asked":"more blue"}
        """
        let v = try decoder.decode(LoopVisualView.self, from: Data(json.utf8))
        #expect(v.current.isDrawing)
        #expect(v.variants.map(\.id) == ["a", "b"])
        #expect(v.variants[1].imageData != nil)
        #expect(v.asked == "more blue")
    }

    @Test func changesAreSentAsTheMacReadsThem() {
        #expect(LoopVisualChange.pick("b").json == ["op": "pick", "id": "b"])
        #expect(LoopVisualChange.lock(true).json == ["op": "lock", "locked": true])
        #expect(LoopVisualChange.redo(note: nil).json == ["op": "redo"])
        #expect(LoopVisualChange.redo(note: "more blue").json == ["op": "redo", "note": "more blue"])
        #expect(LoopVisualChange.color("sky").json == ["op": "color", "color": "sky"])
        #expect(LoopVisualChange.claude.json == ["op": "claude"])
    }

    /// The same numbers as `patternFor` in src/core/visual/shared.ts (pinned in test/visual.test.ts).
    @Test func thePatternMatchesTheMacs() {
        #expect(LoopPattern.hash("crumb") == 94_940_667)
        #expect(LoopPattern.of("crumb") == LoopPattern(color: "#a84d6a", turn: 330, cx: 46, cy: 46, r: 24))
        #expect(LoopPattern.of("party") == LoopPattern.of("party"))
        #expect(LoopPattern.of("party") != LoopPattern.of("crumb"))
        #expect(LoopPattern.rgb("#ffffff")?.g == 1)
        #expect(LoopPattern.rgb("pine") == nil)
    }

    @Test func theFixtureMacChangesThePictureAndToday() async throws {
        let t = FixtureTransport(directory: fixtures)
        let got = try await t.call(.call(PhoneMethod.visualGet, ["crumb"]))
        let view = try #require(try got.result?.decode(LoopVisualView.self))
        #expect(view.variants.count >= 2)
        let other = try #require(view.variants.first { !$0.chosen })

        let picked = try await t.call(.call(PhoneMethod.visualSet, ["crumb", LoopVisualChange.pick(other.id).json]))
        let after = try #require(try picked.result?.decode(LoopVisualView.self))
        #expect(after.variants.first { $0.chosen }?.id == other.id)
        #expect(after.current.byYou)

        let kept = try await t.call(.call(PhoneMethod.visualSet, ["crumb", LoopVisualChange.lock(true).json]))
        #expect(try kept.result?.decode(LoopVisualView.self).current.locked == true)

        guard case let .home(home)? = try await t.snapshot(.home).snapshot?.content else { Issue.record("home"); return }
        let loop = try #require(home.loops.first { $0.name == "crumb" })
        #expect(loop.visual?.locked == true)
        #expect(loop.visual?.byYou == true)

        let bad = try await t.call(.call(PhoneMethod.visualSet, ["crumb", ["op": "pick", "id": "z"]]))
        #expect(bad.ok == false)
    }

    @Test func theDemoLoopsAllHaveAPicture() throws {
        let data = try Data(contentsOf: fixtures.appending(path: "demo/home.json"))
        let env = try decoder.decode(PhoneEnvelope.self, from: data)
        guard case let .home(home)? = env.snapshot?.content else { Issue.record("home"); return }
        #expect(home.mac.capabilities?.contains("visual") == true)
        for loop in home.loops {
            let v = try #require(loop.visual, "\(loop.name) has no picture")
            #expect(v.imageData != nil, "\(loop.name)'s picture doesn't decode")
        }
    }
}
