import XCTest

/// Today's doors into the other tabs (preview v5, ADR-067): New loop opens the Loops tab's sheet,
/// Moodboards switches to the Moodboard tab, and a loop card opens the loop page. On the fixture
/// Mac (`INLOOP_FIXTURES=1`), so it needs only a simulator with the app installed. Screenshots go
/// to INLOOP_SHOTS (pass it as TEST_RUNNER_INLOOP_SHOTS to xcodebuild), prefixed with
/// INLOOP_SHOT_PREFIX (light or dark: set the simulator's appearance first).
final class TodayWiringTests: XCTestCase {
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

    /// Scrolls Today until the element can be tapped.
    private func reveal(_ e: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !(e.exists && e.isHittable) { app.swipeUp() }
    }

    func testNewLoopFromToday() throws {
        let app = launch()
        let button = app.buttons["today-new-loop"]
        XCTAssertTrue(button.waitForExistence(timeout: 20), "Today has no New loop")
        reveal(button, in: app)
        shot("today-newloop-entry")
        button.tap()
        // New loop's first page asks what it's about.
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS[c] 'work on'")).firstMatch
            .waitForExistence(timeout: 15), "New loop didn't open")
        sleep(1)
        shot("today-newloop-sheet")
    }

    func testMoodboardsFromToday() throws {
        let app = launch()
        let button = app.buttons["today-moodboards"]
        XCTAssertTrue(button.waitForExistence(timeout: 20), "Today has no Moodboards")
        reveal(button, in: app)
        shot("today-moodboard-entry")
        button.tap()
        XCTAssertTrue(app.buttons["board-account"].waitForExistence(timeout: 15), "Moodboards didn't open the tab")
        XCTAssertTrue(app.tabBars.buttons["Moodboard"].isSelected)
        shot("today-moodboards-tab")
    }

    func testLoopCardOpensTheLoopPage() throws {
        let app = launch()
        let card = app.buttons["today-loop-crumb"]
        XCTAssertTrue(card.waitForExistence(timeout: 20), "No Crumb loop card on Today")
        reveal(card, in: app)
        card.tap()
        // C's loop page: Work · Plan · Minutes · Charter.
        XCTAssertTrue(app.buttons["segment-work"].waitForExistence(timeout: 15), "The card didn't open the loop page")
        XCTAssertTrue(app.buttons["save-to-loop"].exists, "The loop page lost Save to its moodboard")
        sleep(1)
        shot("today-loop-page")
    }
}
