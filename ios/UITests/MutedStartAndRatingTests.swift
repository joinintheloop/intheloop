import XCTest

/// Things the owner reported on 2026-11-01, on the fixture Mac: a meeting that starts muted
/// says so before you try to talk (and Unmute takes it away), the After card's rating can be
/// changed after the first tap, and New loop's box reads as empty and can be talked into.
/// Screenshots go to INLOOP_SHOTS (TEST_RUNNER_INLOOP_SHOTS).
final class MutedStartAndRatingTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private var app: XCUIApplication { XCUIApplication(bundleIdentifier: "com.intheloop.ios") }
    /// A meeting run from the phone (the fixture `meeting` is run on the Mac): New loop, made, and Meet now.
    static let phoneMeeting = ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-meet", "INLOOP_PERMS": "allowed"]

    func testNewLoopsBoxLooksEmptyAndCanBeDictatedInto() throws {
        let app = launch(["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new"])
        let box = app.textViews["new-loop-about"]
        XCTAssertTrue(box.waitForExistence(timeout: 30), "No box on New loop")
        XCTAssertEqual((box.value as? String) ?? "", "", "The box isn't empty")
        sleep(1)
        shot("new-loop-placeholder")
        let mic = app.buttons["dictate"]
        XCTAssertTrue(mic.exists, "No mic in the box")
        XCTAssertEqual(mic.label, "Dictate")
        mic.tap()
        // The fixture's voice talks; the words arrive in the box as they're heard.
        let stop = app.buttons["Stop dictating"]
        XCTAssertTrue(stop.waitForExistence(timeout: 10), "The mic didn't start listening")
        let end = Date().addingTimeInterval(15)
        while Date() < end, !((box.value as? String) ?? "").contains("pottery") { usleep(200_000) }
        XCTAssertTrue(((box.value as? String) ?? "").contains("pottery"), "No words in the box: \(box.value ?? "")")
        shot("new-loop-dictating")
        stop.tap()
        XCTAssertTrue(app.buttons["Dictate"].waitForExistence(timeout: 10), "Tapping again didn't stop it")
        let said = (box.value as? String) ?? ""
        XCTAssertTrue(said.hasPrefix("A website for my sister"), "The words didn't stay: \(said)")
        shot("new-loop-dictated")
    }

    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String: String]) -> XCUIApplication {
        let app = self.app
        app.terminate()
        app.launchEnvironment = ["INLOOP_FIXTURES": "1"].merging(extra) { _, b in b }
        app.launch()
        return app
    }

    private func shot(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let a = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        if let dir = env["INLOOP_SHOTS"] {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? png.write(to: URL(fileURLWithPath: dir).appending(path: "\(name).png"))
        }
    }

    private func gone(_ e: XCUIElement, timeout: TimeInterval = 10) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end, e.exists { usleep(250_000) }
        return !e.exists
    }

    func testAMeetingThatStartsMutedSaysSoUntilUnmuted() throws {
        let app = launch(Self.phoneMeeting)
        let notice = app.otherElements["start-muted"]
        XCTAssertTrue(notice.waitForExistence(timeout: 40), "Nothing says the meeting started muted")
        XCTAssertTrue(notice.staticTexts["You\u{2019}re muted"].exists)
        XCTAssertTrue(notice.staticTexts["So I can\u{2019}t hear you yet. Unmute to talk, or just type to me."].exists)
        XCTAssertTrue(app.buttons["start-muted-type"].exists, "No way to type")
        // One mic message at a time: the quiet line waits.
        XCTAssertFalse(app.buttons["muted-line"].exists)
        sleep(1)
        shot("start-muted-notice")
        app.buttons["start-muted-unmute"].tap()
        XCTAssertTrue(gone(notice), "Unmute didn't take the notice away")
        shot("start-muted-unmuted")
        // Muting again is the quiet line's job; the notice doesn't come back.
        let mic = app.buttons["call-mic"].exists ? app.buttons["call-mic"] : app.otherElements["call-mic"]
        XCTAssertTrue(mic.waitForExistence(timeout: 10), "No mic button")
        mic.tap()
        XCTAssertTrue(app.buttons["muted-line"].waitForExistence(timeout: 10), "Muting again says nothing")
        XCTAssertFalse(notice.exists, "The start notice came back")
    }

    func testTheStartNoticeCloses() throws {
        let app = launch(Self.phoneMeeting)
        let notice = app.otherElements["start-muted"]
        XCTAssertTrue(notice.waitForExistence(timeout: 40), "Nothing says the meeting started muted")
        app.buttons["start-muted-close"].tap()
        XCTAssertTrue(gone(notice), "Close didn't close it")
        // Still muted, said quietly.
        XCTAssertTrue(app.buttons["muted-line"].waitForExistence(timeout: 10))
    }

    func testTheRatingCanBeChanged() throws {
        let app = launch(["INLOOP_SHOW": "after"])
        let two = app.buttons["rate-2"], four = app.buttons["rate-4"]
        XCTAssertTrue(two.waitForExistence(timeout: 40), "No rating on the After card")
        if !two.isHittable { app.swipeUp() }
        two.tap()
        XCTAssertTrue(waitSelected(two), "The first tap didn't rate")
        XCTAssertTrue(four.isEnabled, "The rating locked after the first tap")
        shot("rating-first")
        four.tap()
        XCTAssertTrue(waitSelected(four), "The second tap didn't change the rating")
        XCTAssertFalse(two.isSelected)
        sleep(1)
        shot("rating-changed")
        // And back down again.
        two.tap()
        XCTAssertTrue(waitSelected(two), "A third tap didn't change it back")
        XCTAssertFalse(four.isSelected)
    }

    private func waitSelected(_ e: XCUIElement, timeout: TimeInterval = 10) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end, !e.isSelected { usleep(250_000) }
        return e.isSelected
    }
}
