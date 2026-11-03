import XCTest

/// ADR-095: a question Claude looks into in the background, on the phone. The fixture Mac
/// (`INLOOP_JOB`) sends the meeting a job once its stage is up; the chip shows it in the status
/// line, Tell me has Claude say the answer (the phone speaks it, reports it heard, and the
/// answer's detail lands in the chat), Cancel drops it, and a job that found nothing says so for a
/// few seconds. Screenshots go to INLOOP_SHOTS (TEST_RUNNER_INLOOP_SHOTS), as in TodayWiringTests.
final class JobChipTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private var app: XCUIApplication { XCUIApplication(bundleIdentifier: "com.intheloop.ios") }

    override func setUp() { continueAfterFailure = false }

    /// `show`: "meeting" is a meeting voiced on the Mac (the screenshots' one); "call" is one
    /// started on this phone, which speaks Claude's lines itself.
    private func launch(job: String, show: String = "meeting") -> XCUIApplication {
        let app = self.app
        app.terminate()
        app.launchEnvironment = ["INLOOP_FIXTURES": "1", "INLOOP_SHOW": show, "INLOOP_PERMS": "allowed", "INLOOP_JOB": job]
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

    private func chip(_ app: XCUIApplication) -> XCUIElement { app.descendants(matching: .any)["job-chip"].firstMatch }

    /// Waits until `check` holds, polling.
    private func until(_ seconds: TimeInterval, _ check: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if check() { return true }
            usleep(250_000)
        }
        return check()
    }

    func testWorkingChipOpensToCancelAndTellMeSaysTheAnswer() throws {
        let app = launch(job: "working")
        let chip = chip(app)
        XCTAssertTrue(chip.waitForExistence(timeout: 90), "No job chip")
        XCTAssertTrue(chip.label.contains("Claude is looking into: What does one customer cost"), chip.label)
        XCTAssertTrue(chip.label.contains("Still looking"), chip.label)
        let tell = app.buttons["job-tell"]
        XCTAssertTrue(tell.exists && tell.label == "Tell me now", tell.label)
        XCTAssertFalse(app.buttons["job-cancel"].exists, "Cancel shows before the chip is opened")
        sleep(2)
        shot("phone-chip-working")
        // A tap on the chip: the whole question, and Cancel.
        chip.tap()
        XCTAssertTrue(app.buttons["job-cancel"].waitForExistence(timeout: 5), "No Cancel after a tap on the chip")
        shot("phone-chip-working-open")
        tell.tap()
        XCTAssertTrue(until(20) { chip.exists && chip.label.contains("answer") && !chip.label.contains("ready") },
                      "The chip didn't show Claude's answer being said")
        XCTAssertFalse(app.buttons["job-tell"].exists, "Tell me while the answer is being said")
        shot("phone-chip-saying")
    }

    /// A meeting on this phone: Tell me, the phone says the answer's line to the end and reports
    /// it heard, the fixture Mac files it as said, the chip goes, and the detail is in the chat.
    func testOnAPhoneMeetingTheAnswerIsSaidHeardAndLandsInTheChat() throws {
        let app = launch(job: "working", show: "call")
        let chip = chip(app)
        XCTAssertTrue(chip.waitForExistence(timeout: 90), "No job chip")
        // Past the catch-up after connecting, so the answer is said, not caught up.
        sleep(3)
        app.buttons["job-tell"].tap()
        XCTAssertTrue(until(45) { !chip.exists }, "The chip stayed after the answer was said")
        app.buttons["Chat"].tap()
        let detail = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'not where each came from'")).firstMatch
        XCTAssertTrue(detail.waitForExistence(timeout: 10), "The answer's detail isn't in the chat")
        shot("phone-chip-said-chat")
    }

    func testReadyChipOffersTellMe() throws {
        let app = launch(job: "ready")
        let chip = chip(app)
        XCTAssertTrue(chip.waitForExistence(timeout: 90), "No job chip")
        XCTAssertTrue(until(10) { chip.label.contains("answer is ready") }, chip.label)
        XCTAssertTrue(chip.label.contains("cost per customer by channel"), chip.label)
        XCTAssertEqual(app.buttons["job-tell"].label, "Tell me")
        sleep(1)
        shot("phone-chip-ready")
    }

    func testCancelDropsTheChip() throws {
        let app = launch(job: "working")
        let chip = chip(app)
        XCTAssertTrue(chip.waitForExistence(timeout: 90), "No job chip")
        chip.tap()
        let cancel = app.buttons["job-cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5), "No Cancel")
        cancel.tap()
        XCTAssertTrue(until(10) { !chip.exists }, "The chip stayed after Cancel")
    }

    func testAFailedJobSaysSoThenGoes() throws {
        let app = launch(job: "failed")
        let chip = chip(app)
        XCTAssertTrue(until(90) { chip.exists && chip.label.contains("find that") }, "No \"couldn't find that\" chip")
        XCTAssertFalse(app.buttons["job-tell"].exists)
        // A moment for the frame to catch up with what the accessibility tree already says.
        usleep(800_000)
        shot("phone-chip-failed")
        XCTAssertTrue(until(10) { !chip.exists }, "The failed chip stayed")
    }

    func testTwoOpenJobsShowTheNewestAndOneMore() throws {
        let app = launch(job: "several")
        let chip = chip(app)
        XCTAssertTrue(chip.waitForExistence(timeout: 90), "No job chip")
        XCTAssertTrue(chip.label.contains("What does one customer cost"), "Not the newest: \(chip.label)")
        XCTAssertTrue(chip.label.contains("1 more"), chip.label)
        sleep(1)
        shot("phone-chip-several")
    }
}
