import XCTest

/// New loop to the loop's page and its first meeting, on the fixture Mac (`INLOOP_FIXTURES=1`),
/// and the loop page's top once it scrolls. The fixture Mac can hold a new loop out of its
/// snapshots for a while (`INLOOP_SNAPSHOT_LAG`), as Connect does with Today's document, which is
/// how "Not on this Mac" showed for a loop just made (the owner, Nov 1). Screenshots go to
/// INLOOP_SHOTS (TEST_RUNNER_INLOOP_SHOTS for xcodebuild), prefixed with INLOOP_SHOT_PREFIX.
final class NewLoopTests: XCTestCase {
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
            let prefix = env["INLOOP_SHOT_PREFIX"].map { "\($0)-" } ?? ""
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? png.write(to: URL(fileURLWithPath: dir).appending(path: "\(prefix)\(name).png"))
        }
    }

    private var notOnThisMac: XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS[c] 'Not on this Mac'")).firstMatch
    }

    /// Create, with Today a minute behind (Connect): the page after Create offers the first meeting;
    /// Later opens the loop at once, never "Not on this Mac".
    func testAJustMadeLoopOpensAtOnce() throws {
        let app = launch(["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-create", "INLOOP_SNAPSHOT_LAG": "60"])
        let meet = app.buttons["new-loop-meet-now"]
        XCTAssertTrue(meet.waitForExistence(timeout: 40), "No 'Start the first meeting' after Create")
        XCTAssertTrue(app.buttons["new-loop-later"].exists)
        sleep(1)
        shot("after-create")
        app.buttons["new-loop-later"].tap()
        XCTAssertTrue(app.buttons["segment-charter"].waitForExistence(timeout: 10), "The new loop's page didn't open")
        XCTAssertFalse(notOnThisMac.exists, "A loop just made said Not on this Mac")
        sleep(2)
        XCTAssertFalse(notOnThisMac.exists, "A loop just made said Not on this Mac")
        shot("fresh-loop")
        // Its charter arrives through `phone:loop` while Today still lags.
        XCTAssertTrue(app.buttons["charter-edit"].waitForExistence(timeout: 15), "The new loop's charter never came")
        shot("fresh-loop-charter")
        // Nothing made yet: the Work tab says what's coming, not "nothing here".
        app.buttons["segment-work"].tap()
        XCTAssertTrue(app.otherElements["loop-first-steps"].waitForExistence(timeout: 10)
            || app.descendants(matching: .any)["loop-first-steps"].waitForExistence(timeout: 5), "No first steps on an empty Work tab")
        XCTAssertTrue(app.buttons["first-steps-start"].exists, "The empty Work tab has no Start the first meeting")
        sleep(1)
        shot("first-steps")
        app.swipeUp()
        sleep(1)
        shot("first-steps-more")
    }

    /// Create, then Start the first meeting: the call opens over the loop's page.
    func testStraightIntoTheFirstMeeting() throws {
        let app = launch(["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-create"])
        let meet = app.buttons["new-loop-meet-now"]
        XCTAssertTrue(meet.waitForExistence(timeout: 40), "No 'Start the first meeting' after Create")
        meet.tap()
        // The call's top bar has Minimize.
        XCTAssertTrue(app.buttons["Minimize"].waitForExistence(timeout: 20), "The first meeting didn't open")
        sleep(3)
        shot("kickoff")
    }

    /// The step and role pages: a pick, then another; no grey tile on the one left behind.
    func testPicksMoveCleanly() throws {
        let app = launch(["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-role"])
        let coworker = app.buttons["role-collaborator"]
        XCTAssertTrue(coworker.waitForExistence(timeout: 30), "No role cards")
        sleep(2)
        shot("pick-role-before")
        let intern = app.buttons["role-intern"]
        if !intern.isHittable { app.swipeUp() }
        intern.tap()
        shot("pick-role-moving")
        sleep(1)
        shot("pick-role-after")
        XCTAssertTrue(intern.isSelected, "The new pick isn't selected")

        let step = launch(["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-step"])
        let day = step.buttons["step-day"]
        XCTAssertTrue(day.waitForExistence(timeout: 30), "No step choices")
        if !day.isSelected { day.tap() }
        sleep(1)
        shot("pick-step-before")
        step.buttons["step-v1"].tap()
        shot("pick-step-moving")
        sleep(1)
        shot("pick-step-after")
        XCTAssertTrue(step.buttons["step-v1"].isSelected)
    }

    /// A loop scrolled to its charter: the bar is paper with the loop's name, the segments right
    /// under it, nothing showing between.
    func testScrolledLoopTop() throws {
        let app = launch(["INLOOP_SHOW": "loop:crumb", "INLOOP_SEGMENT": "charter"])
        XCTAssertTrue(app.buttons["segment-charter"].waitForExistence(timeout: 30))
        sleep(3)
        app.swipeUp(velocity: .slow)
        sleep(2)
        shot("loop-scrolled-charter")
        XCTAssertTrue(app.buttons["segment-charter"].isHittable, "The segments scrolled away instead of pinning")
    }
}
