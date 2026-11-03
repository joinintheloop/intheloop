import Foundation
import Testing
@testable import InLoopKit

/// ADR-069: the Outer Loop on the phone. `outer:view` decodes as the Mac sends it, each decision
/// goes out in exactly the Mac's (strict) shape, and the fixture Mac sorts a dump and keeps.
@Suite("Outer Loop: brain dumps and their review")
struct OuterLoopTests {
    /// What `phoneOuter` sends: a dump sorting, one sorted with every destination, and Move's lists.
    static let view = #"""
    {"offers":{"interview":true,"dump":false},"interviewed":"2026-10-29T08:00:00.000Z",
     "dumps":[
      {"id":"dump_01jbq8m2k7x9w3t5r6y4p0n1zz","kind":"dump","from":"phone","at":"2026-10-30T17:00:00.000Z",
       "status":"sorting","excerpt":"The bakery site needs Saturday hours","pending":0,"items":[]},
      {"id":"dump_01jbq8m2k7x9w3t5r6y4p0n1a2","kind":"dump","from":"mac","at":"2026-10-30T09:40:00.000Z",
       "status":"sorted","excerpt":"Never on Sundays…","pending":4,"items":[
        {"id":"p1","dest":"about","text":"A morning person.","why":"You said so.","state":"pending"},
        {"id":"p2","dest":"memory","text":"No Sundays.","why":"You said never on Sundays.","state":"kept","memoryKind":"dont","result":"Claude will remember this"},
        {"id":"p3","dest":"pin","text":"Sage green","why":"You love it.","state":"pending","board":null,"pinKind":"color","color":"#9caf88","title":"Sage green"},
        {"id":"p4","dest":"note","text":"Saturday hours 8 to 2.","why":"You said.","state":"skipped","loop":"crumb"},
        {"id":"p5","dest":"loop","text":"Learn watercolor.","why":"You said.","state":"pending","title":"Learn watercolor"},
        {"id":"p6","dest":"pin","text":"Ferns","why":"You said.","state":"pending","board":"crumb","pinKind":"link","url":"https://example.com/ferns","futureField":1}
       ]},
      {"id":"dump_01jbq8m2k7x9w3t5r6y4p0n1bb","kind":"interview","from":"mac","at":"2026-10-29T08:00:00.000Z",
       "status":"failed","error":"Claude couldn’t sort this yet: busy","excerpt":"I run a bakery","pending":0,"items":[]}
     ],
     "loops":[{"name":"crumb","title":"Crumb and Co"},{"name":"party","title":"Mia's 40th garden party"}],
     "boards":[{"key":null,"title":"Everything you like"},{"key":"crumb","title":"Crumb and Co"}]}
    """#

    @Test func decodesTheView() throws {
        let v = try JSONDecoder().decode(PhoneOuterView.self, from: Data(Self.view.utf8))
        #expect(v.offers.interview && !v.offers.dump && v.interviewed != nil)
        #expect(v.dumps.map(\.status) == ["sorting", "sorted", "failed"])
        #expect(v.dumps[0].isSorting && v.dumps[2].isFailed && v.dumps[2].error?.contains("busy") == true)
        #expect(v.dumps[2].name == "Your set-up interview")
        let d = v.dumps[1]
        #expect(d.pending == 4 && d.items.count == 6)
        #expect(d.items[1].memoryKind == "dont" && d.items[1].isKept && d.items[1].result == "Claude will remember this")
        #expect(d.items[2].board == nil && d.items[2].color == "#9caf88" && d.items[2].pinKind == "color")
        #expect(d.items[3].loop == "crumb" && d.items[3].isSkipped)
        #expect(d.items[5].url == "https://example.com/ferns" && d.items[5].board == "crumb")
        // Grouped in the review's order.
        #expect(d.groups.map(\.dest) == ["about", "memory", "pin", "note", "loop"])
        #expect(d.groups.first { $0.dest == "pin" }?.items.map(\.id) == ["p3", "p6"])
        // Waiting for the person: the one sorting, the one with pending items, the failed one.
        #expect(v.toReview.count == 3 && v.pendingTotal == 4)
        #expect(v.boards.first?.key == nil && v.boardTitle(nil) == "Everything you like" && v.boardTitle("crumb") == "Crumb and Co")
        #expect(v.loopTitle("party") == "Mia's 40th garden party")
        #expect(d.items[2].whereTo == .pin(board: nil) && d.items[1].whereTo == .memory(.dont) && d.items[3].whereTo == .note(loop: "crumb"))
        // Encoding keeps the account board's null, so a cached view reads the same.
        let again = try JSONDecoder().decode(PhoneOuterView.self, from: JSONEncoder().encode(v))
        #expect(again == v)
        let boards = String(decoding: try Wire.encoder().encode(v.boards), as: UTF8.self)
        #expect(boards.contains(#"{"key":null,"title":"Everything you like"}"#))
    }

    @Test func destinationWordsMatchTheMac() {
        #expect(OuterDest.allCases.map(\.label) == ["About you", "For Claude to remember", "For a moodboard", "For a loop", "New loops to start"])
        #expect(OuterDest.pin.keep == "Pins this on the moodboard.")
        #expect(OuterDest.loop.keep == "Starts this loop. Its first meeting checks the details with you.")
    }

    private func wire(_ d: OuterDecision) throws -> String {
        // As it goes in a call's arguments.
        let env = PhoneEnvelope.call(PhoneMethod.outerDecide, ["dump_x", "p1", d.json])
        let args = try #require(env.call?.args)
        return String(decoding: try Wire.encoder().encode(args[2]), as: UTF8.self)
    }

    @Test func decisionsGoOutInTheMacsShape() throws {
        #expect(try wire(.keep()) == #"{"action":"keep"}"#)
        #expect(try wire(.keep(text: "Fewer words")) == #"{"action":"keep","text":"Fewer words"}"#)
        #expect(try wire(.skip) == #"{"action":"skip"}"#)
        #expect(try wire(.undoSkip) == #"{"action":"undo-skip"}"#)
        #expect(try wire(.move(.about)) == #"{"action":"move","to":{"dest":"about"}}"#)
        #expect(try wire(.move(.loop)) == #"{"action":"move","to":{"dest":"loop"}}"#)
        #expect(try wire(.move(.memory(.do))) == #"{"action":"move","to":{"dest":"memory","memoryKind":"do"}}"#)
        #expect(try wire(.move(.memory(.dont))) == #"{"action":"move","to":{"dest":"memory","memoryKind":"dont"}}"#)
        #expect(try wire(.move(.pin(board: nil))) == #"{"action":"move","to":{"board":null,"dest":"pin"}}"#)
        #expect(try wire(.move(.pin(board: "crumb"))) == #"{"action":"move","to":{"board":"crumb","dest":"pin"}}"#)
        #expect(try wire(.move(.note(loop: "party"))) == #"{"action":"move","to":{"dest":"note","loop":"party"}}"#)
        // And each reads back (the fixture Mac), while anything with an extra field doesn't.
        for d: OuterDecision in [.keep(), .keep(text: "x"), .edit(text: "y"), .skip, .undoSkip, .move(.about), .move(.loop),
                                 .move(.memory(.dont)), .move(.pin(board: nil)), .move(.pin(board: "a")), .move(.note(loop: "b"))] {
            #expect(OuterDecision(json: d.json) == d)
        }
        #expect(OuterDecision(json: ["action": "skip", "why": "x"]) == nil)
        #expect(OuterDecision(json: ["action": "move", "to": ["dest": "pin"]]) == nil)
        #expect(OuterDecision(json: ["action": "move", "to": ["dest": "about", "loop": "x"]]) == nil)
    }

    @Test func outerMethodsAreLiveWhereTheMacSaysSo() {
        #expect(PhoneMethod.liveOnly.contains(PhoneMethod.outerDecide) && PhoneMethod.liveOnly.contains(PhoneMethod.outerRetry))
        #expect(!PhoneMethod.liveOnly.contains(PhoneMethod.outerDump))
    }

    @Test func fixtureMacSortsAndKeeps() async throws {
        let mac = FixtureTransport(directory: fixtures, options: .init(outerSort: .milliseconds(150)))
        func view() async throws -> PhoneOuterView {
            let r = try await mac.call(.call(PhoneMethod.outerView))
            return try #require(try r.result?.decode(PhoneOuterView.self))
        }
        let before = try await view()
        #expect(before.boards.first?.key == nil && before.loops.contains { $0.name == "crumb" })
        let sent = try await mac.call(.call(PhoneMethod.outerDump, [.string(FixtureOuter.demoText)]))
        let id = try #require(sent.result?["id"]?.string)
        #expect(id.range(of: "^dump_[0-9a-z]{26}$", options: .regularExpression) != nil)
        #expect(try await view().dump(id)?.isSorting == true)
        try await Task.sleep(for: .milliseconds(250))
        let sorted = try #require(try await view().dump(id))
        #expect(sorted.status == "sorted" && sorted.pending == sorted.items.count && sorted.items.count >= 5)
        #expect(Set(sorted.items.map(\.dest)) == Set(OuterDest.allCases.map(\.rawValue)))

        func decide(_ item: String, _ d: OuterDecision) async throws -> PhoneOuterDump {
            let r = try await mac.call(.call(PhoneMethod.outerDecide, [.string(id), .string(item), d.json]))
            #expect(r.ok, "\(r.error?.message ?? "")")
            return try #require(try r.result?.decode(PhoneOuterDump.self))
        }
        var d = try await decide("p1", .keep())
        #expect(d.items[0].isKept && d.items[0].result == "Added to About me" && d.pending == sorted.pending - 1)
        d = try await decide("p2", .skip)
        #expect(d.items[1].isSkipped)
        d = try await decide("p2", .undoSkip)
        #expect(d.items[1].isPending)
        d = try await decide("p2", .move(.pin(board: "crumb")))
        #expect(d.items[1].dest == "pin" && d.items[1].board == "crumb" && d.items[1].pinKind == "note")
        d = try await decide("p2", .keep(text: "Short   emails"))
        #expect(d.items[1].text == "Short emails" && d.items[1].result == "Pinned on Crumb and Co")
        // Kept is kept: Skip is refused, as on the Mac.
        let skipKept = try await mac.call(.call(PhoneMethod.outerDecide, [.string(id), "p1", OuterDecision.skip.json]))
        #expect(!skipKept.ok && skipKept.error?.message == "That one is already kept.")
        let empty = try await mac.call(.call(PhoneMethod.outerDump, ["   "]))
        #expect(!empty.ok)
    }
}
