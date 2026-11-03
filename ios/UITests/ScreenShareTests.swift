import XCTest

/// "Show Claude my screen" (ADR-081) on the fixture Mac: the App Intent's handling with a
/// fixture screenshot lands it on the stage as "Your screen" and Claude points at part of it; the
/// call bar's ⋯ offers it; You has the setup card and the picture in picture switch; and picture
/// in picture, as far as the simulator shows it. Screenshots go to INLOOP_SHOTS
/// (TEST_RUNNER_INLOOP_SHOTS for xcodebuild) as well as the result bundle.
final class ScreenShareTests: XCTestCase {
    private var app: XCUIApplication { XCUIApplication(bundleIdentifier: "com.intheloop.ios") }

    override func setUp() {
        continueAfterFailure = false
    }

    func testAScreenshotFromTheShortcutLandsOnTheStage() throws {
        let app = launch(["INLOOP_SHOW": "meeting-screen", "INLOOP_PERMS": "allowed"])
        let stage = app.descendants(matching: .any)["stage-screen"]
        XCTAssertTrue(stage.waitForExistence(timeout: 30), "the screenshot is on the stage")
        // Claude's answer points at part of it (the fixture Mac's reply, a moment later).
        let said = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'I can see your screen'")).firstMatch
        XCTAssertTrue(said.waitForExistence(timeout: 10), "Claude talks about it")
        sleep(1)
        shot("phone-stage-screen")

        // The bar's ⋯ has it, with the promise.
        let more = app.buttons["call-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 5))
        more.tap()
        XCTAssertTrue(app.buttons["Show Claude a screenshot"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Set up one press"].exists)
        shot("phone-meeting-more")
        app.buttons["Set up one press"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["screen-promise"].waitForExistence(timeout: 5))
        shot("phone-setup-in-meeting")
    }

    func testYouHasTheSetupCardAndThePipSwitch() throws {
        let app = launch(["INLOOP_TAB": "you"])
        let row = app.buttons["you-screen"]
        scrollTo(row, in: app)
        XCTAssertTrue(row.exists, "You › Show Claude your screen")
        let pip = app.switches["you-pip"]
        scrollTo(pip, in: app)
        XCTAssertTrue(pip.exists)
        XCTAssertEqual(pip.value as? String, "1", "picture in picture is on by default")
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["screen-promise"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["screen-open-shortcuts"].exists)
        shot("phone-setup-card")
        app.swipeUp()
        shot("phone-setup-card-2")
    }

    /// Picture in picture: started from the meeting, then Home. The simulator may not show the
    /// window; the screenshot says what it did.
    func testPictureInPictureFromTheMeeting() throws {
        let app = launch(["INLOOP_SHOW": "meeting-pip", "INLOOP_PERMS": "allowed"])
        XCTAssertTrue(app.buttons["call-more"].waitForExistence(timeout: 30))
        sleep(4)
        shot("phone-pip-started")
        XCUIDevice.shared.press(.home)
        sleep(3)
        shot("phone-pip-home")
        app.activate()
    }

    /// ADR-088: a live share, its frames written to the App Group as the broadcast extension
    /// would (the simulator can't run one). You talk over the app, an error alert comes up while
    /// you talk, and your line goes with both frames: the stage shows "Your screen", the chip
    /// says you're sharing, ⋯ offers Stop, and the chip stops it.
    func testALiveShareSendsFramesWithYourLine() throws {
        let app = launch(["INLOOP_SHOW": "meeting-live", "INLOOP_PERMS": "allowed"])
        let chip = app.buttons["live-share-chip"]
        XCTAssertTrue(chip.waitForExistence(timeout: 30), "the meeting says you're sharing")
        shot("live-share-chip")
        let stage = app.descendants(matching: .any)["stage-screen"]
        XCTAssertTrue(stage.waitForExistence(timeout: 20), "the frames are on the stage")
        sleep(4)
        shot("live-share-stage")
        // Your line went after the frames: it's in the chat.
        app.buttons["Chat"].tap()
        let said = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'I tapped save'")).firstMatch
        XCTAssertTrue(said.waitForExistence(timeout: 10), "your line went with them")
        shot("live-share-chat")
        app.swipeDown(velocity: .fast)
        sleep(1)

        let more = app.buttons["call-more"]
        more.tap()
        XCTAssertTrue(app.buttons["call-more-stop-sharing"].waitForExistence(timeout: 5), "⋯ offers Stop while sharing")
        XCTAssertFalse(app.buttons["call-more-share-live"].exists)
        shot("live-share-more")
        app.buttons["call-more-stop-sharing"].tap()
        XCTAssertTrue(chip.waitForNonExistence(timeout: 5), "one tap stops it")
        shot("live-share-stopped")
    }

    /// ⋯ › Share your screen, the first time: what Claude sees, and that everything on screen
    /// shows, before iOS's own sheet.
    func testSharingTheScreenSaysWhatClaudeSeesFirst() throws {
        let app = launch(["INLOOP_SHOW": "meeting", "INLOOP_PERMS": "allowed"])
        let more = app.buttons["call-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 30))
        more.tap()
        let share = app.buttons["call-more-share-live"]
        XCTAssertTrue(share.waitForExistence(timeout: 5), "⋯ offers Share your screen")
        shot("live-share-menu")
        share.tap()
        XCTAssertTrue(app.descendants(matching: .any)["live-share-promise"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["live-share-start"].exists)
        shot("live-share-first-time")
    }

    private func launch(_ env: [String: String]) -> XCUIApplication {
        let app = self.app
        app.terminate()
        app.launchEnvironment = ["INLOOP_FIXTURES": "1"].merging(env) { _, b in b }
        app.launch()
        return app
    }

    private func shot(_ name: String) {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        if let dir = ProcessInfo.processInfo.environment["INLOOP_SHOTS"], !dir.isEmpty {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? s.pngRepresentation.write(to: URL(fileURLWithPath: dir).appending(path: "\(name).png"))
        }
    }

    private func scrollTo(_ e: XCUIElement, in app: XCUIApplication, tries: Int = 6) {
        var n = 0
        while !(e.exists && e.isHittable), n < tries {
            app.swipeUp()
            n += 1
        }
    }
}
