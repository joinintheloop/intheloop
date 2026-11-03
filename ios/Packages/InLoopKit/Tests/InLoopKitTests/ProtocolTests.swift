import Foundation
import Testing
@testable import InLoopKit

/// `ios/Fixtures`, written by `scripts/phone-fixtures.ts` from the Mac's own types.
let fixtures = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().appending(path: "Fixtures")

func fixture(_ name: String) throws -> PhoneEnvelope {
    let data = try Data(contentsOf: fixtures.appending(path: name))
    return try Wire.decoder.decode(PhoneEnvelope.self, from: data)
}

@Suite("Every fixture decodes")
struct ProtocolTests {
    @Test func everyFixtureDecodesAndRoundTrips() throws {
        let files = try FileManager.default.contentsOfDirectory(at: fixtures, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
        #expect(files.count >= 8)
        for f in files {
            let env = try Wire.decoder.decode(PhoneEnvelope.self, from: Data(contentsOf: f))
            #expect(env.v == phoneProtocol, "\(f.lastPathComponent)")
            // What the phone writes back (an outbox, a cache) reads the same.
            let again = try Wire.decoder.decode(PhoneEnvelope.self, from: Wire.encoder().encode(env))
            #expect(again == env, "\(f.lastPathComponent) round trip")
        }
    }

    @Test func demoFixturesDecode() throws {
        let demo = fixtures.appending(path: "demo")
        for name in ["home", "loop-crumb", "loop-party", "loop-running", "loop-investors"] {
            let env = try Wire.decoder.decode(PhoneEnvelope.self, from: Data(contentsOf: demo.appending(path: "\(name).json")))
            #expect(env.snapshot != nil, "\(name)")
        }
    }

    @Test func hello() throws {
        let h = try #require(try fixture("hello.json").hello)
        #expect(h.mac == "Jack's Mac mini")
        #expect(h.protocol == 2)
        #expect(h.capabilities.contains("meetings"))
    }

    @Test func callNote() throws {
        let env = try fixture("call-note.json")
        #expect(env.from == .phone)
        let call = try #require(env.call)
        #expect(call.method == PhoneMethod.workNote)
        #expect(call.args == ["crumb", "Make the preorder button green."])
    }

    @Test func callLeave() throws {
        let call = try #require(try fixture("call-leave.json").call)
        #expect(call.method == PhoneMethod.leave)
        #expect(call.args.isEmpty)
    }

    @Test func results() throws {
        let ok = try #require(try fixture("result-ok.json").result)
        #expect(ok.ok && ok.for == "fx-call-note" && ok.repeat == nil)
        #expect(ok.result?["feedbackId"]?.string == "fb_k2x9")
        let again = try #require(try fixture("result-repeat.json").result)
        #expect(again.repeat == true && again.for == ok.for)
        let err = try #require(try fixture("result-error.json").result)
        #expect(!err.ok && err.error?.message == "The phone can't do that.")
    }

    @Test func homeSnapshot() throws {
        let snap = try #require(try fixture("snapshot-home.json").snapshot)
        #expect(snap.name == "home" && snap.rev == 12)
        guard case let .home(home) = snap.content else { Issue.record("not home"); return }
        #expect(home.mac.name == "Jack's Mac mini" && home.mac.awake)
        #expect(home.loops.map(\.name) == ["crumb", "party"])
        #expect(home.loops[0].state == .ready)
        #expect(home.loops[0].prepared?.sections == ["What changed", "Your call", "Next"])
        #expect(home.loops[1].progress?.current == "menu page")
        #expect(home.calendar.count == 2 && home.calendar[1].isBuild)
        #expect(home.inbox.first?.isOpenQuestion == true)
        #expect(home.live?.project == "crumb")
        #expect(home.loops[0].next != nil, "ISO dates with milliseconds parse")
    }

    @Test func loopSnapshot() throws {
        let snap = try #require(try fixture("snapshot-loop.json").snapshot)
        #expect(snap.project == "crumb")
        guard case let .loop(loop) = snap.content else { Issue.record("not a loop"); return }
        #expect(loop.work.map(\.kind) == ["page", "deck", "sheet"])
        #expect(loop.meetings.first?.decisions == ["Use the drawn emblem", "Launch Friday"])
        #expect(loop.meetings.first?.excerpt.first?.who == "claude")
        #expect(loop.questions.first?.id == "q_logo")
    }

    @Test func eventsDecodeAndUnknownIsOther() throws {
        let batch = try #require(try fixture("events.json").events)
        #expect(batch.seq == 7 && batch.boot == "boot-a1")
        let kinds = batch.events.map(\.kind)
        #expect(kinds.count == 8)
        guard case let .stage(item, segment) = kinds[0] else { Issue.record("stage"); return }
        #expect(item == .site(page: "index.html", caption: "The new header") && segment == "change-a")
        #expect(kinds[1] == .presence(.speaking))
        #expect(kinds[2] == .spoken("The bakery name is now the first thing you see."))
        guard case let .ask(ask) = kinds[5], case let .choice(id, question, options) = ask else { Issue.record("ask"); return }
        #expect(id == "ask_1" && question.hasPrefix("Use your Instagram") && options.map(\.id) == ["A", "B"])
        #expect(options[1].detail == "Matches the hand-made look")
        #expect(kinds[6] == .answered(id: "ask_1", text: "Keep the drawn emblem"))
        #expect(kinds[7] == .other("a-future-event"))
    }

    @Test func unknownBodyKindAndBrokenEventsNeverFail() throws {
        let json = """
        {"v":2,"id":"x","ts":1,"from":"mac","body":{"kind":"telepathy","mood":"good"}}
        """
        let env = try Wire.decoder.decode(PhoneEnvelope.self, from: Data(json.utf8))
        #expect(env.body == .other(kind: "telepathy"))
        let events = """
        {"v":2,"id":"y","ts":1,"from":"mac","body":{"kind":"events","seq":1,"boot":"b","events":[
          {"type":"ask","ask":{"kind":"choice"}},{"type":"spoken"},{"type":"stage","item":{"kind":"hologram"}},{"type":"presence","presence":"dancing"}
        ]}}
        """
        let batch = try #require(Wire.envelope(Data(events.utf8))?.events)
        #expect(batch.events[0].kind == .other("ask"))
        #expect(batch.events[1].kind == .other("spoken"))
        #expect(batch.events[2].kind == .stage(.other("hologram"), segment: nil))
        #expect(batch.events[3].kind == .presence(.idle))
        // A different protocol version is dropped, not misread.
        #expect(Wire.envelope(Data(json.replacingOccurrences(of: "\"v\":2", with: "\"v\":3").utf8)) == nil)
        #expect(Wire.envelope(Data("not json".utf8)) == nil)
    }

    @Test func callEnvelopeMatchesTheMacsShape() throws {
        let env = PhoneEnvelope.call(PhoneMethod.meetingAnswer, [Answer.choice(id: "ask_1", optionId: "B").json])
        let obj = try #require(try JSONSerialization.jsonObject(with: Wire.encoder().encode(env)) as? [String: Any])
        #expect(obj["v"] as? Int == 2 && obj["from"] as? String == "phone")
        let body = try #require(obj["body"] as? [String: Any])
        #expect(body["kind"] as? String == "call" && body["method"] as? String == "meeting:answer")
        let arg = try #require((body["args"] as? [[String: Any]])?.first)
        #expect(arg["optionId"] as? String == "B" && arg["kind"] as? String == "choice")
        // Ids look like the Mac's: 9 base-36 time digits, a dash, 20 hex.
        #expect(env.id.range(of: #"^[0-9a-z]{9}-[0-9a-f]{20}$"#, options: .regularExpression) != nil)
        let rate = try JSONSerialization.jsonObject(with: Wire.encoder().encode(Answer.rate(id: "r", score: 4, note: "").json)) as? [String: Any]
        #expect(rate?["score"] as? Int == 4)
    }
}
