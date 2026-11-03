import XCTest

/// A meeting on the phone from start to finish, on the fixture Mac (the owner, 2026-11-02, after
/// a meeting on his iPhone: "start was clunky and slow"). The first seconds before Claude speaks,
/// then a meeting taken on the phone: joined, Claude's first words, a typed turn, Next, the
/// agenda (a jump, and a check on what's been covered), Leave and the After card.
/// Screenshots go to INLOOP_SHOTS (TEST_RUNNER_INLOOP_SHOTS), as in the other UI tests.
final class MeetingWalkTests: XCTestCase {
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

    private func labelled(_ app: XCUIApplication, _ format: String, _ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: format, words)).firstMatch
    }

    private func wait(_ timeout: TimeInterval, until ok: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end, !ok() { usleep(250_000) }
        return ok()
    }

    /// Before Claude's first words: Claude is visibly opening the meeting, and the plan is there
    /// to read, rather than a blank stage and "getting ready".
    func testTheOpeningSaysClaudeIsOpeningTheMeeting() throws {
        let app = launch(["INLOOP_SHOW": "meeting-opening"])
        let plan = app.buttons["call-plan"]
        XCTAssertTrue(plan.waitForExistence(timeout: 60), "No plan line")
        sleep(2)
        shot("meeting-opening")
        XCTAssertTrue(labelled(app, "label CONTAINS[c] %@", "opening the meeting").exists, "Nothing says Claude is opening the meeting")
        XCTAssertFalse(app.staticTexts["Claude is getting ready"].exists, "Still says Claude is getting ready")
        // The plan is on the stage while it waits, as on the Mac.
        XCTAssertTrue(labelled(app, "label CONTAINS[c] %@", "Preorder button").exists, "The plan isn't on the stage")
    }

    func testAPhoneMeetingEndToEnd() throws {
        // New loop, made, and Meet now: a meeting this phone takes (the fixture's own `meeting`
        // is run on the Mac).
        let app = launch(MutedStartAndRatingTests.phoneMeeting)
        let plan = app.buttons["call-plan"]
        XCTAssertTrue(plan.waitForExistence(timeout: 90), "Didn't join")
        shot("walk-1-joined")

        // Claude's first words, as a caption.
        let claude = labelled(app, "label BEGINSWITH %@", "Claude: ")
        XCTAssertTrue(claude.waitForExistence(timeout: 30), "No caption from Claude")
        sleep(1)
        shot("walk-2-first-words")

        // A turn, typed: the start-muted notice offers it.
        let type = app.buttons["start-muted-type"]
        if type.waitForExistence(timeout: 5) { type.tap() } else { app.buttons["Chat"].tap() }
        let field = app.textFields["Message to Claude"], view = app.textViews["Message to Claude"]
        XCTAssertTrue(wait(15) { field.exists || view.exists }, "No chat box")
        let box = field.exists ? field : view
        box.tap()
        box.typeText("Can the preorder button be green?")
        // The chat's Send, beside the box (the keyboard has a Send key too).
        let sends = app.buttons.matching(NSPredicate(format: "label == 'Send'")).allElementsBoundByIndex
        let send = sends.first { abs($0.frame.midY - box.frame.midY) < 40 } ?? sends[0]
        send.tap()
        XCTAssertTrue(labelled(app, "label CONTAINS %@", "preorder button be green").waitForExistence(timeout: 10), "The typed line isn't in the chat")
        sleep(1)
        shot("walk-3-chat")
        app.buttons["Done"].firstMatch.tap()

        // Next moves the meeting on.
        let before = plan.label
        app.buttons["Next"].tap()
        XCTAssertTrue(wait(20) { plan.label != before }, "Next didn't move the meeting: \(plan.label)")
        sleep(1)
        shot("walk-4-next")

        // The agenda: covered sections have a check, and a tap jumps.
        plan.tap()
        let header = app.buttons["section-header"]
        XCTAssertTrue(header.waitForExistence(timeout: 10), "No sections")
        XCTAssertEqual(header.value as? String, "Covered")
        shot("walk-5-agenda")
        // The part that's on now: a tap closes the list (it used to do nothing).
        let now = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'section-' AND value == 'Now'")).firstMatch
        XCTAssertTrue(now.exists, "No part marked Now")
        now.tap()
        XCTAssertTrue(wait(15) { !header.exists }, "Tapping the part that's on didn't close the list")
        plan.tap()
        XCTAssertTrue(header.waitForExistence(timeout: 10), "The plan didn't open again")
        // Back to the first part, already covered.
        app.buttons["section-header"].tap()
        XCTAssertTrue(wait(20) { plan.label.contains("Part 1 of 5") }, "The jump didn't land: \(plan.label)")
        // The sheet closes after the jump (slowly on a busy Mac): the bar is under it.
        XCTAssertTrue(wait(15) { !header.exists }, "The plan stayed open after the jump")
        sleep(1)
        shot("walk-6-jumped")

        // Leave: the meeting wraps up and the After card shows.
        app.buttons["Leave the meeting"].tap()
        // If the logo decision came up first, Leave asks before dropping it.
        let confirm = app.sheets.buttons["Leave"].firstMatch
        if confirm.waitForExistence(timeout: 3) { confirm.tap() }
        XCTAssertTrue(app.staticTexts["That's the meeting."].waitForExistence(timeout: 30), "No After card")
        sleep(2)
        shot("walk-7-after")
    }
}
