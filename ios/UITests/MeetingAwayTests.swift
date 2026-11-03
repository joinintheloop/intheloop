import XCTest

/// Leaving the app mid-meeting pauses it (ADR-083): on the fixture Mac, a meeting started on the
/// phone (`INLOOP_SHOW=call`), the app sent to the home screen and brought back shows "Paused
/// when you left" with Resume and End; Resume takes the line away. With `INLOOP_AWAY_LIMIT` set
/// short, coming back after it ends the meeting instead. Screenshots go to INLOOP_SHOTS
/// (TEST_RUNNER_INLOOP_SHOTS), as in TodayWiringTests.
final class MeetingAwayTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private var app: XCUIApplication { XCUIApplication(bundleIdentifier: "com.intheloop.ios") }

    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String: String] = [:]) -> XCUIApplication {
        let app = self.app
        app.terminate()
        app.launchEnvironment = ["INLOOP_FIXTURES": "1", "INLOOP_SHOW": "call", "INLOOP_PERMS": "allowed"].merging(extra) { _, b in b }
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

    /// In the call: its mic button is up.
    private func inCall(_ app: XCUIApplication) -> Bool {
        app.descendants(matching: .any)["call-mic"].firstMatch.waitForExistence(timeout: 90)
    }

    func testLeavingPausesAndResumeBringsItBack() throws {
        let app = launch()
        XCTAssertTrue(inCall(app), "The meeting didn't start")
        sleep(3)
        shot("pause-1-in-call")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackgroundSuspended, timeout: 15) || app.wait(for: .runningBackground, timeout: 5),
                      "The app didn't go to the background")
        sleep(2)
        app.activate()
        let resume = app.buttons["away-resume"]
        XCTAssertTrue(resume.waitForExistence(timeout: 15), "No Resume after coming back")
        XCTAssertTrue(app.buttons["away-end"].exists, "No End beside Resume")
        XCTAssertTrue(app.staticTexts["Paused when you left"].exists || app.otherElements.containing(NSPredicate(format: "label CONTAINS 'Paused when you left'")).firstMatch.exists)
        shot("pause-2-back-paused")
        resume.tap()
        let end = Date().addingTimeInterval(10)
        while Date() < end, resume.exists { usleep(200_000) }
        XCTAssertFalse(resume.exists, "Resume stayed up")
        XCTAssertTrue(inCall(app), "Resume left the call")
        shot("pause-3-resumed")
    }

    /// ADR-087: the app opened again mid-meeting (an update installed over it) finds the meeting
    /// paused, with Resume, rather than starting the mic and the audio by itself.
    func testAMeetingFoundAfterARelaunchWaitsForResume() throws {
        let app = launch(["INLOOP_RELAUNCHED": "1"])
        let resume = app.buttons["away-resume"]
        XCTAssertTrue(resume.waitForExistence(timeout: 90), "The meeting didn't come back paused")
        XCTAssertTrue(app.buttons["away-end"].exists, "No End beside Resume")
        shot("relaunch-1-paused")
        resume.tap()
        let end = Date().addingTimeInterval(10)
        while Date() < end, resume.exists { usleep(200_000) }
        XCTAssertFalse(resume.exists, "Resume stayed up")
        XCTAssertTrue(inCall(app), "Resume left the call")
        shot("relaunch-2-resumed")
    }

    func testTooLongAwayEndsTheMeeting() throws {
        let app = launch(["INLOOP_AWAY_LIMIT": "3"])
        XCTAssertTrue(inCall(app), "The meeting didn't start")
        sleep(3)
        XCUIDevice.shared.press(.home)
        // The simulator can take several seconds to report the app in the background (that's
        // when the pause starts), so the time away is well past the limit.
        _ = app.wait(for: .runningBackgroundSuspended, timeout: 15)
        sleep(8)
        app.activate()
        // Left as Leave does: no Resume, and the call wraps up.
        sleep(2)
        XCTAssertFalse(app.buttons["away-resume"].exists, "Resume offered after the limit")
        shot("pause-4-ended-after-limit")
    }
}
