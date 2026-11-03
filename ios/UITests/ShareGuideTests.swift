import XCTest

/// Today's share-sheet card (ADR-066): each row opens the guide at that step, bigger, one step
/// at a time; a swipe and Next move on, Back goes back, Done on the last step closes it. On the
/// fixture Mac with the card showing (`INLOOP_SHOW=sharecard`). Screenshots go to INLOOP_SHOTS
/// (pass it as TEST_RUNNER_INLOOP_SHOTS to xcodebuild), prefixed with INLOOP_SHOT_PREFIX.
final class ShareGuideTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private var app: XCUIApplication { XCUIApplication(bundleIdentifier: "com.intheloop.ios") }

    override func setUp() { continueAfterFailure = false }

    private func launch(arguments: [String] = []) -> XCUIApplication {
        let app = self.app
        app.terminate()
        app.launchEnvironment = ["INLOOP_FIXTURES": "1", "INLOOP_SHOW": "sharecard"]
        app.launchArguments = arguments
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

    private func reveal(_ e: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !(e.exists && e.isHittable) { app.swipeUp() }
    }

    private func step(_ n: Int, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)["share-guide-step-\(n)"]
    }

    /// The page on screen: the one whose words are inside the window (the pager keeps its
    /// neighbours loaded off to the side).
    private func onScreen(_ n: Int, in app: XCUIApplication, timeout: TimeInterval = 5) -> Bool {
        let e = step(n, in: app)
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if e.exists, app.windows.firstMatch.frame.contains(e.frame) { return true }
            usleep(200_000)
        } while Date() < deadline
        return false
    }

    /// A swipe across the page: a long, quick drag, like a thumb. `app.swipeLeft()` is short and
    /// its speed varies with the machine's load, so on a busy Mac the pager sometimes snapped back.
    private func swipe(_ app: XCUIApplication, forward: Bool) {
        let window = app.windows.firstMatch
        let from = window.coordinate(withNormalizedOffset: CGVector(dx: forward ? 0.88 : 0.12, dy: 0.4))
        let to = window.coordinate(withNormalizedOffset: CGVector(dx: forward ? 0.12 : 0.88, dy: 0.4))
        from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .fast, thenHoldForDuration: 0)
    }

    func testRowOpensTheGuideAndSwipesThroughTheSteps() throws {
        let app = launch()
        let row = app.buttons["share-step-2"]
        XCTAssertTrue(row.waitForExistence(timeout: 30), "Today has no share-sheet card rows")
        reveal(row, in: app)
        sleep(2)
        shot("card")
        row.tap()

        // It opens at the row tapped, with Back (not the first step).
        XCTAssertTrue(step(2, in: app).waitForExistence(timeout: 10), "The guide didn't open")
        XCTAssertTrue(onScreen(2, in: app), "The guide didn't open at step 2")
        XCTAssertTrue(app.buttons["share-guide-back"].exists, "No Back on step 2")
        sleep(1)
        shot("step2")

        // A swipe moves on.
        swipe(app, forward: true)
        XCTAssertTrue(onScreen(3, in: app), "Swiping didn't move to step 3")
        sleep(1)
        shot("step3")

        // Next moves on; on the last step it says Done.
        app.buttons["share-guide-next"].tap()
        XCTAssertTrue(onScreen(4, in: app), "Next didn't move to step 4")
        XCTAssertTrue(app.buttons["share-guide-done"].waitForExistence(timeout: 3), "The last step has no Done")
        sleep(1)
        shot("step4")

        // Back goes back, and so does a swipe the other way; step 1 has no Back. One move at a
        // time: a swipe made while the page is still sliding is dropped.
        app.buttons["share-guide-back"].tap()
        XCTAssertTrue(onScreen(3, in: app), "Back didn't move to step 3")
        swipe(app, forward: false)
        XCTAssertTrue(onScreen(2, in: app), "Swiping back didn't reach step 2")
        swipe(app, forward: false)
        XCTAssertTrue(onScreen(1, in: app), "Swiping back didn't reach step 1")
        XCTAssertFalse(app.buttons["share-guide-back"].exists, "Step 1 shouldn't have Back")
        sleep(1)
        shot("step1")

        // Close puts Today back.
        app.buttons["share-guide-close"].tap()
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertFalse(step(1, in: app).exists, "Close didn't close the guide")
    }

    func testDoneClosesTheGuide() throws {
        let app = launch()
        let row = app.buttons["share-step-4"]
        XCTAssertTrue(row.waitForExistence(timeout: 30), "Today has no share-sheet card rows")
        reveal(row, in: app)
        row.tap()
        XCTAssertTrue(app.buttons["share-guide-done"].waitForExistence(timeout: 10), "Step 4 has no Done")
        app.buttons["share-guide-done"].tap()
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertFalse(step(4, in: app).exists, "Done didn't close the guide")
    }

    /// The largest accessibility text size: the words wrap in full and Next can still be reached.
    func testLargeText() throws {
        let app = launch(arguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXL"])
        let row = app.buttons["share-step-1"]
        XCTAssertTrue(row.waitForExistence(timeout: 30), "Today has no share-sheet card rows")
        reveal(row, in: app)
        row.tap()
        XCTAssertTrue(step(1, in: app).waitForExistence(timeout: 10), "The guide didn't open")
        sleep(1)
        shot("large-text")
        XCTAssertTrue(app.buttons["share-guide-next"].isHittable, "Next is out of reach at large text")
        app.buttons["share-guide-next"].tap()
        XCTAssertTrue(onScreen(2, in: app), "Next didn't move to step 2 at large text")
    }
}
