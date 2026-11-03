import XCTest

/// ADR-084 on the fixture Mac: the Loops tab leads to every loop's work, which searches and
/// filters by kind; a deck found there opens in the viewer and swipes; and a loop's own Work
/// marks what's new and finds a piece by name. Screenshots go to INLOOP_SHOTS (pass it as
/// TEST_RUNNER_INLOOP_SHOTS to xcodebuild), prefixed with INLOOP_SHOT_PREFIX.
final class WorkLibraryTests: XCTestCase {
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

    /// Loops tab → Search all your work → every loop's work, new first; a search; a kind; a deck
    /// opened and swiped to its next slide.
    func testLibraryFromTheLoopsTab() throws {
        let app = launch(["INLOOP_TAB": "loops"])
        let row = app.buttons["work-search-all"]
        XCTAssertTrue(row.waitForExistence(timeout: 20), "The Loops tab has no way to the work")
        sleep(1)
        shot("loops-tab-search")
        row.tap()
        let deck = app.buttons["work-hit-crumb-decks/pitch.slides.md"]
        XCTAssertTrue(deck.waitForExistence(timeout: 10), "The library doesn't list Crumb's deck")
        sleep(1)
        shot("library")

        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "No search field")
        field.tap()
        field.typeText("deck")
        XCTAssertTrue(app.buttons["work-hit-investors-decks/q4.slides.md"].waitForExistence(timeout: 5),
                      "Searching for decks didn't find the investors' deck")
        XCTAssertFalse(app.buttons["work-hit-crumb-budget.csv"].exists, "A sheet matched a search for decks")
        sleep(1)
        shot("library-search")

        app.buttons["work-hit-crumb-decks/pitch.slides.md"].tap()
        sleep(3)
        app.swipeLeft()
        sleep(2)
        shot("library-deck-open")
    }

    /// The kind filter keeps only that kind. (Decks: the chip on screen without scrolling the
    /// bar, so the tap lands on it.)
    func testFilterByKind() throws {
        let app = launch(["INLOOP_TAB": "loops", "INLOOP_LOOPS": "library"])
        let decks = app.buttons["work-kind-slides"]
        XCTAssertTrue(decks.waitForExistence(timeout: 60), "No kind filter")
        XCTAssertTrue(app.buttons["work-hit-crumb-budget.csv"].waitForExistence(timeout: 10))
        decks.tap()
        XCTAssertTrue(app.buttons["work-hit-crumb-decks/pitch.slides.md"].waitForExistence(timeout: 10))
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.buttons["work-hit-crumb-budget.csv"])
        wait(for: [gone], timeout: 10)
        sleep(1)
        shot("library-decks")
    }

    /// A loop's own Work: New on what changed since the last meeting, and a search by name.
    func testLoopWorkSearch() throws {
        let app = launch(["INLOOP_SHOW": "loop:crumb"])
        let field = app.textFields["work-search"]
        XCTAssertTrue(field.waitForExistence(timeout: 20), "The loop's Work has no search")
        XCTAssertTrue(app.descendants(matching: .any)["work-new-line"].exists, "No line for what's new")
        sleep(1)
        shot("loop-work-new")
        field.tap()
        field.typeText("story")
        XCTAssertTrue(app.buttons["work-docs/story.md"].waitForExistence(timeout: 5), "Search didn't find the story")
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.buttons["work-budget.csv"])
        wait(for: [gone], timeout: 5)
        sleep(1)
        shot("loop-work-search")
    }
}
