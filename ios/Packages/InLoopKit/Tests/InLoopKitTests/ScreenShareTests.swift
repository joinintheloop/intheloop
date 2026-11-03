import Foundation
import Testing
@testable import InLoopKit

/// "Show Claude my screen" (ADR-081): the screenshot's size and parts, the leave-the-app rule,
/// the stage item, the share sheet's hand-off, and the fixture Mac putting it on stage.
@Suite("Showing Claude your screen")
struct ScreenShareTests {
    // MARK: Leaving the app: picture in picture or pause

    @Test func leavingTheAppIsPipOnlyWhenOnAndPossible() {
        #expect(CallLeave.onLeaveApp(pipEnabled: true, pipPossible: true) == .pip)
        #expect(CallLeave.onLeaveApp(pipEnabled: true, pipPossible: false) == .pause)
        #expect(CallLeave.onLeaveApp(pipEnabled: false, pipPossible: true) == .pause)
        #expect(CallLeave.onLeaveApp(pipEnabled: false, pipPossible: false) == .pause)
    }

    @Test func pictureInPictureIsOnUnlessTurnedOff() throws {
        let d = try #require(UserDefaults(suiteName: "screen-tests-\(UUID().uuidString)"))
        #expect(CallLeave.enabled(d))
        d.set(false, forKey: CallLeave.settingKey)
        #expect(!CallLeave.enabled(d))
    }

    // MARK: The picture

    @Test func aScreenshotKeepsAtMost1600PixelsAndNoMore() throws {
        // A phone's screenshot, 1179 × 2556 (an iPhone 15's), as the PNG iOS makes.
        let shot = try #require(ScreenShot.prepare(noisePNG(1179, 2556), maxBytes: ScreenLimits.lanBytes))
        #expect(max(shot.width, shot.height) == 1600)
        #expect(shot.jpeg.count <= ScreenLimits.lanBytes)
        #expect(shot.jpeg.prefix(2) == Data([0xFF, 0xD8]))
        // A small one isn't made bigger.
        let small = try #require(ScreenShot.prepare(noisePNG(300, 500), maxBytes: ScreenLimits.lanBytes))
        #expect(small.width == 300 && small.height == 500)
        #expect(ScreenShot.prepare(Data("not a picture".utf8), maxBytes: 1000) == nil)
    }

    @Test func overTheWiFiItGoesWholeInOneCall() throws {
        let shot = try #require(ScreenShot.prepare(noisePNG(800, 1600), maxBytes: ScreenSend.maxBytes(.lan)))
        let parts = ScreenSend.parts(shot, route: .lan, from: .shortcut, note: "  why is this red?  ")
        #expect(parts.count == 1)
        #expect(parts[0].part == 1 && parts[0].of == 1 && parts[0].id == shot.id)
        #expect(Data(base64Encoded: parts[0].data) == shot.jpeg)
        #expect(parts[0].note == "why is this red?")
        #expect(parts[0].width == shot.width && parts[0].height == shot.height)
    }

    @Test func throughConnectEachPartSealsIntoOneCommand() throws {
        let shot = try #require(ScreenShot.prepare(noisePNG(1179, 2556), maxBytes: ScreenSend.maxBytes(.relay)))
        #expect(shot.jpeg.count <= ScreenLimits.relayBytes)
        let parts = ScreenSend.parts(shot, route: .relay, from: .share, note: String(repeating: "a", count: 900))
        #expect(parts.count > 1 && parts.count <= ScreenLimits.relayParts)
        #expect(parts.allSatisfy { $0.of == parts.count && $0.note?.count == ScreenLimits.note })
        #expect(parts.map(\.part) == Array(1...parts.count))
        // Every part, as the envelope that carries it, fits one sealed Connect command.
        for p in parts {
            let env = PhoneEnvelope.call(PhoneMethod.meetingScreen, [try JSONValue.from(p)])
            #expect(CloudTransport.fitsCommand(try Wire.encoder().encode(env).count))
        }
        // Put back together, they're the picture.
        let whole = parts.reduce(into: Data()) { $0.append(Data(base64Encoded: $1.data)!) }
        #expect(whole == shot.jpeg)
    }

    @Test func idsAreOnesTheMacTakes() {
        let id = ScreenSend.newId()
        #expect(id.range(of: "^[A-Za-z0-9_-]{8,40}$", options: .regularExpression) != nil)
        #expect(ScreenSend.newId() != id)
    }

    @Test func whySomethingCantGoIsSaidPlainly() {
        #expect(ScreenSend.blocked(live: false, reachable: true, macTakes: true) == .noMeeting)
        #expect(ScreenSend.blocked(live: true, reachable: false, macTakes: true) == .macAway)
        #expect(ScreenSend.blocked(live: true, reachable: true, macTakes: false) == .macTooOld)
        #expect(ScreenSend.blocked(live: true, reachable: true, macTakes: nil) == nil)
        #expect(ScreenSend.macTakesScreens(["meetings", "screen"]) == true)
        #expect(ScreenSend.macTakesScreens(["meetings"]) == false)
        #expect(ScreenSend.macTakesScreens(nil) == nil)
    }

    // MARK: On the stage

    @Test func theStageItemReadsWithItsBox() throws {
        let raw: JSONValue = ["kind": "screen", "id": "scr_0123456789abcdef", "caption": "Your screen",
                              "box": ["x": .number(0.1), "y": .number(0.5), "w": .number(0.8), "h": .number(0.1)]]
        let item = StageItem(raw)
        #expect(item == .screen(id: "scr_0123456789abcdef", box: Box(x: 0.1, y: 0.5, w: 0.8, h: 0.1)))
        #expect(item.headline == "Your screen" && item.label == "Your screen" && !item.hasPicture)
        #expect(StageItem(["kind": "screen", "id": "scr_0123456789abcdef"]) == .screen(id: "scr_0123456789abcdef", box: nil))
        // Without an id it's something the phone can't draw.
        #expect(StageItem(["kind": "screen"]) == .other("screen"))
    }

    @Test func claudesBoxIsInThePicturesOwnPoints() throws {
        let t = try #require(screenTarget(Box(x: 0.1, y: 0.5, w: 0.8, h: 0.1), width: 400, height: 800))
        #expect(t == Box(x: 40, y: 400, w: 320, h: 80))
        // Clamped to the picture; nonsense is no box.
        #expect(screenTarget(Box(x: 0.75, y: 0.75, w: 0.5, h: 0.5), width: 100, height: 100) == Box(x: 75, y: 75, w: 25, h: 25))
        #expect(screenTarget(Box(x: 0.2, y: 0.2, w: 0, h: 0.1), width: 100, height: 100) == nil)
        #expect(screenTarget(nil, width: 100, height: 100) == nil)
    }

    @Test func aTapOnYourScreenshotIsWords() {
        #expect(screenPointWords(x: 100, y: 600, width: 400, height: 800) == "a spot on my screenshot, about 25% across and 75% down")
    }

    // MARK: The share sheet's hand-off

    @Test func theShareSheetHandsAScreenshotToTheApp() throws {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let drop = ScreenDrop(directory: dir.appending(path: "screens"))
        let now = Date()
        let fresh = try drop.put(Data([0xFF, 0xD8, 1, 2]), PendingScreen(at: now.addingTimeInterval(-10), note: "this one"))
        let old = try drop.put(Data([0xFF, 0xD8, 3]), PendingScreen(at: now.addingTimeInterval(-600)))
        let waiting = drop.pending(at: now)
        #expect(waiting.fresh.map(\.id) == [fresh.id])
        #expect(waiting.stale.map(\.id) == [old.id])
        #expect(drop.image(fresh) == Data([0xFF, 0xD8, 1, 2]))
        drop.remove(fresh)
        #expect(drop.pending(at: now).fresh.isEmpty && drop.image(fresh) == nil)
    }

    @Test func aLiveMeetingMarkGoesStale() {
        let dir = tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let now = Date()
        LiveMeetingMark(project: "crumb", title: "Crumb and Co", since: now, takesScreens: true).save(to: dir)
        #expect(LiveMeetingMark.load(from: dir, at: now)?.project == "crumb")
        #expect(LiveMeetingMark.load(from: dir, at: now.addingTimeInterval(LiveMeetingMark.staleAfter + 1)) == nil)
        LiveMeetingMark.remove(from: dir)
        #expect(LiveMeetingMark.load(from: dir, at: now) == nil)
    }

    // MARK: The fixture Mac

    @Test func aScreenshotLandsOnStageOnceEveryPartIsIn() async throws {
        let mac = FixtureTransport(directory: fixtures, options: .init(replay: .onStart, speed: 1000))
        let stream = mac.events()
        let reader = Task {
            var s = AppState()
            reduce(&s, .startingMeeting(project: "crumb", title: "Crumb and Co", at: .now))
            for try await env in stream {
                reduce(&s, .received(env, at: .now))
                if case .screen(_, _?)? = s.meeting?.stage { break }
            }
            return s
        }
        try await Task.sleep(for: .milliseconds(50))
        // Not before the meeting is on.
        let shot = try #require(ScreenShot.prepare(noisePNG(1179, 2556), maxBytes: ScreenSend.maxBytes(.relay)))
        let parts = ScreenSend.parts(shot, route: .relay, from: .shortcut)
        let early = try await mac.call(.call(PhoneMethod.meetingScreen, [try JSONValue.from(parts[0])]))
        #expect(!early.ok)
        _ = try await mac.call(.call(PhoneMethod.meetingStart, ["crumb", .null, ["channel": "phone"]]))
        for (i, p) in parts.enumerated() {
            let r = try await mac.call(.call(PhoneMethod.meetingScreen, [try JSONValue.from(p)]))
            #expect(r.ok)
            #expect(r.result?["complete"]?.bool == (i == parts.count - 1))
        }
        let state = try await reader.value
        let m = try #require(state.meeting)
        guard case let .screen(id, box)? = m.stage else { Issue.record("not on stage"); return }
        #expect(id == shot.id && box != nil)
        #expect(m.transcript.contains { $0.who == .you && $0.text == "Here's my screen." })
    }
}
