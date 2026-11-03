import XCTest

/// The loop page's moodboard strip on the fixture Mac: the newest pins with Claude's line on
/// them, a pin opening in place, See all opening the loop's whole board, the Add card's Save
/// menu, and an empty board's ideas for what to pin first. Screenshots go to INLOOP_SHOTS (pass
/// it as TEST_RUNNER_INLOOP_SHOTS to xcodebuild), prefixed with INLOOP_SHOT_PREFIX.
final class LoopMoodStripTests: XCTestCase {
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

    func testPinsSeeAllAndAdd() throws {
        let app = launch(["INLOOP_SHOW": "loop:crumb", "INLOOP_SCROLL": "mood"])
        let pin = app.buttons["loop-mood-pin"].firstMatch
        XCTAssertTrue(pin.waitForExistence(timeout: 20), "The loop page shows no pins")
        XCTAssertTrue(app.buttons["loop-mood-look"].exists, "Nothing says what the pins are for")
        sleep(1)
        shot("loop-mood-strip")

        pin.tap()
        let done = app.buttons["Done"]
        XCTAssertTrue(done.waitForExistence(timeout: 10), "A pin didn't open")
        XCTAssertTrue(app.buttons["pin-more"].exists, "The pin opened without its menu")
        done.tap()

        let add = app.descendants(matching: .any)["loop-mood-add"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 10), "No Add card on the strip")
        add.tap()
        XCTAssertTrue(app.buttons["Choose a photo"].waitForExistence(timeout: 10), "Add didn't offer the Save menu")
        XCTAssertTrue(app.buttons["Paste a link"].exists)
        sleep(1)
        shot("loop-mood-add")
        // Away from the menu, to close it.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()

        let seeAll = app.buttons["loop-mood-see-all"]
        XCTAssertTrue(seeAll.waitForExistence(timeout: 10))
        seeAll.tap()
        XCTAssertTrue(app.staticTexts["Crumb and Co website"].waitForExistence(timeout: 10), "See all didn't open the loop's board")
        sleep(1)
        shot("loop-mood-see-all")
    }

    func testAnEmptyBoardSuggestsWhatToPin() throws {
        let app = launch(["INLOOP_SHOW": "loop:running", "INLOOP_SCROLL": "mood"])
        let empty = app.staticTexts["loop-mood-empty"]
        XCTAssertTrue(empty.waitForExistence(timeout: 20), "Nothing says what pins are for")
        // A 10k plan is a coaching loop: its first idea is a picture of the goal.
        let idea = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'where you want to get to'")).firstMatch
        XCTAssertTrue(idea.exists, "An empty board doesn't suggest what to pin for this loop")
        XCTAssertTrue(app.descendants(matching: .any)["loop-mood-add"].firstMatch.exists, "No way to add the first pin")
        sleep(1)
        shot("loop-mood-empty")
    }
}
