import XCTest

/// Each loop's picture (ADR-080) on the fixture Mac: the Loops tab shows Claude's drawings in
/// place of the letter, the loop's page leads with it, and tapping it opens the one place to
/// change it (Claude's other ideas, a colour, an emoji, keep it). Screenshots go to INLOOP_SHOTS
/// (pass it as TEST_RUNNER_INLOOP_SHOTS to xcodebuild), prefixed with INLOOP_SHOT_PREFIX.
final class LoopVisualsTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private var app: XCUIApplication { XCUIApplication(bundleIdentifier: "com.intheloop.ios") }

    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String: String] = [:]) -> XCUIApplication {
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

    /// The Loops tab, as it opens: a screenshot (also the "before" when run on an older build).
    func testLoopsTab() throws {
        let app = launch(["INLOOP_TAB": "loops"])
        XCTAssertTrue(app.buttons["new-loop"].waitForExistence(timeout: 20), "The Loops tab didn't open")
        sleep(2)
        shot("loops-tab")
    }

    /// Today's loop cards carry the pictures too.
    func testTodayCards() throws {
        let app = launch()
        let card = app.buttons["today-loop-crumb"]
        XCTAssertTrue(card.waitForExistence(timeout: 20), "No Crumb card on Today")
        for _ in 0..<4 where !card.isHittable { app.swipeUp() }
        sleep(1)
        shot("today-cards")
    }

    /// The loop's page leads with its picture; a tap opens the sheet that changes it, and a pick
    /// there changes the picture on the page.
    func testChangeTheLoopsPicture() throws {
        let app = launch(["INLOOP_SHOW": "loop:crumb"])
        let tile = app.buttons["loop-visual"]
        XCTAssertTrue(tile.waitForExistence(timeout: 20), "The loop's page has no picture to tap")
        sleep(1)
        shot("loop-detail")
        tile.tap()
        XCTAssertTrue(app.staticTexts["Loop picture"].waitForExistence(timeout: 10), "The picture sheet didn't open")
        let variant = app.buttons["visual-variant-b"]
        XCTAssertTrue(variant.waitForExistence(timeout: 10), "Claude's other ideas aren't offered")
        sleep(1)
        shot("loop-visual-sheet")
        variant.tap()
        // The fixture Mac answers after a moment, as a real one does.
        let chosen = expectation(for: NSPredicate(format: "isSelected == true"), evaluatedWith: app.buttons["visual-variant-b"])
        wait(for: [chosen], timeout: 10)
        app.buttons["visual-color-rose"].tap()
        let rose = expectation(for: NSPredicate(format: "isSelected == true"), evaluatedWith: app.buttons["visual-color-rose"])
        wait(for: [rose], timeout: 10)
        let keep = app.switches["visual-keep"]
        XCTAssertTrue(keep.exists, "No way to keep the picture")
        keep.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        let kept = expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: keep)
        wait(for: [kept], timeout: 10)
        sleep(1)
        shot("loop-visual-sheet-changed")
    }
}
