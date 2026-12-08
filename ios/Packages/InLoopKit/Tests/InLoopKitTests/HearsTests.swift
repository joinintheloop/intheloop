import Foundation
import Testing
@testable import InLoopKit

/// B23: the Mac sends the loop's own words, and the phone's recognizer listens for them until the
/// meeting ends.
@Suite("The loop's words for the recognizer")
struct HearsTests {
    @Test func theMeetingsEventsCarryTheWordsUntilItEnds() {
        var s = AppState()
        func send(_ seq: Int, _ events: [JSONValue]) {
            reduce(&s, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: seq, boot: "b", events: events.map(PhoneEvent.init)))), at: .now))
        }
        send(1, [["type": "hears", "words": ["Julianne", 3, "ingredients", "Launch this publicly"]]])
        #expect(s.hears == ["Julianne", "ingredients", "Launch this publicly"])
        // A newer list replaces it: the script was made, or the charter changed.
        send(2, [["type": "hears", "words": ["bake sale"]]])
        #expect(s.hears == ["bake sale"])
        send(3, [["type": "host", "text": "Hello."], ["type": "meeting-ended"]])
        #expect(s.hears == [])
    }

    @Test func clearedEvenWhenThisPhoneFollowedNoMeeting() {
        var s = AppState()
        let events: [JSONValue] = [["type": "hears", "words": ["crumb"]], ["type": "meeting-ended"]]
        reduce(&s, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 1, boot: "b", events: events.map(PhoneEvent.init)))), at: .now))
        #expect(s.meeting == nil)
        #expect(s.hears == [])
    }

    @Test func aBrokenEventIsIgnored() {
        #expect(PhoneEvent(["type": "hears"]).kind == .other("hears"))
    }
}
