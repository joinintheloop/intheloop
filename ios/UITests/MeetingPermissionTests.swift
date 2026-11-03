import XCTest

/// The mic in a meeting when iOS said no (ADR-070), on the fixture Mac with `INLOOP_PERMS`
/// pretending what iOS says (the simulator can't revoke speech recognition). Tapping Unmute
/// with the mic off opens the guide back to Settings; Type instead opens the chat. Screenshots
/// go to INLOOP_SHOTS (TEST_RUNNER_INLOOP_SHOTS), as in TodayWiringTests.
final class MeetingPermissionTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private var app: XCUIApplication { XCUIApplication(bundleIdentifier: "com.intheloop.ios") }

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

    /// The banner (a meeting run from the phone) or the line above the controls (run on the Mac).
    private func micOffSaid(_ app: XCUIApplication) -> Bool {
        let line = app.buttons["muted-line"], fix = app.buttons["mic-off-fix"]
        let end = Date().addingTimeInterval(40)
        while Date() < end, !line.exists, !fix.exists { sleep(1) }
        return fix.exists || (line.exists && line.label.contains("off in Settings"))
    }

    func testUnmuteWithTheMicOffShowsTheWayBack() throws {
        let app = launch(["INLOOP_SHOW": "meeting", "INLOOP_PERMS": "mic-off"])
        // The call says the mic is off before anyone taps anything. The fixture's meeting runs on
        // the Mac, so it's the quiet line; a meeting run from the phone shows the banner.
        XCTAssertTrue(micOffSaid(app), "Nothing says the mic is off")
        let mic = app.buttons["call-mic"].exists ? app.buttons["call-mic"] : app.otherElements["call-mic"]
        XCTAssertTrue(mic.waitForExistence(timeout: 10), "No mic button")
        mic.tap()
        let settings = app.buttons["mic-guide-settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 10), "Unmute didn't open the guide")
        // Only the switch that's off is named.
        XCTAssertTrue(app.staticTexts["Turn on Microphone."].exists || app.otherElements.containing(NSPredicate(format: "label CONTAINS 'Turn on Microphone'")).firstMatch.exists)
        XCTAssertFalse(app.otherElements.containing(NSPredicate(format: "label CONTAINS 'Turn on Speech Recognition'")).firstMatch.exists)
        shot("uitest-mic-guide")
        // Typing instead closes the guide and opens the chat.
        app.buttons["mic-guide-type"].tap()
        XCTAssertTrue(app.textFields["Message to Claude"].waitForExistence(timeout: 10)
            || app.textViews["Message to Claude"].waitForExistence(timeout: 2), "Type instead didn't open the chat")
    }

    /// ADR-082: "This meeting" jumps to a section on a tap, and checks the ones covered (the owner,
    /// Nov 1: "I'm not able to adjust").
    func testTheAgendaJumpsToASection() throws {
        let app = launch(["INLOOP_SHOW": "meeting"])
        let plan = app.buttons["call-plan"]
        XCTAssertTrue(plan.waitForExistence(timeout: 40), "No plan line")
        let now = plan.label
        plan.tap()
        let logo = app.buttons["section-logo"]
        XCTAssertTrue(logo.waitForExistence(timeout: 10), "No sections")
        // Before the one that's on now: covered.
        XCTAssertEqual(app.buttons["section-header"].value as? String, "Covered")
        shot("uitest-agenda-sheet")
        logo.tap()
        let end = Date().addingTimeInterval(20)
        while Date() < end, !plan.label.contains("Part 4 of 5") { sleep(1) }
        XCTAssertTrue(plan.label.contains("Part 4 of 5"), "Still at \(plan.label)")
        XCTAssertNotEqual(plan.label, now)
        shot("uitest-agenda-jumped")
    }

    func testBlockedSpeechSaysWhoCanAllowIt() throws {
        let app = launch(["INLOOP_SHOW": "meeting", "INLOOP_PERMS": "speech-blocked"])
        XCTAssertTrue(micOffSaid(app), "Nothing says the mic is off")
        let mic = app.buttons["call-mic"].exists ? app.buttons["call-mic"] : app.otherElements["call-mic"]
        XCTAssertTrue(mic.waitForExistence(timeout: 10), "No mic button")
        mic.tap()
        XCTAssertTrue(app.staticTexts["Blocked on this iPhone"].waitForExistence(timeout: 10), "No restriction guide")
        // No Settings steps that wouldn't work.
        XCTAssertFalse(app.buttons["mic-guide-settings"].exists)
    }
}
