import XCTest

/// "Can't reach your Mac" (ADR-074): with the fixture Mac out of reach for each reason the phone
/// can tell apart (INLOOP_MAC / INLOOP_CONNECT), Today's line names the case, and tapping it opens
/// the sheet with the likely cause, the fix where there is one, and the checklist. Screenshots go
/// to INLOOP_SHOTS (TEST_RUNNER_INLOOP_SHOTS for xcodebuild), prefixed with INLOOP_SHOT_PREFIX.
final class ReachSheetTests: XCTestCase {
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

    private func contains(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).containing(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
    }

    /// Each case: its launch switches, what the line says, and the fix button (nil: none).
    private let cases: [(String, [String: String], String, String?)] = [
        ("asleep", ["INLOOP_CONNECT": "asleep"], "is asleep", nil),
        ("slept", ["INLOOP_MAC": "slept"], "is asleep", nil),
        ("closed", ["INLOOP_MAC": "closed"], "In the Loop is closed", nil),
        ("nolocal", ["INLOOP_MAC": "nolocal"], "Local Network is off", "Open Settings"),
        ("cellular", ["INLOOP_MAC": "cellular"], "Wi-Fi", "Turn on Connect"),
        ("wifi", ["INLOOP_MAC": "asleep"], "answering", "Turn on Connect"),
        ("norelay", ["INLOOP_CONNECT": "norelay"], "Can\u{2019}t reach Connect", nil),
        ("nonet", ["INLOOP_MAC": "nonet"], "This iPhone is offline", nil),
        ("unknown", ["INLOOP_MAC": "unknown"], "Can\u{2019}t reach", nil),
    ]

    func testEachCaseSaysWhichAndOpensItsSheet() throws {
        for (name, extra, says, fix) in cases {
            let app = launch(extra)
            let line = app.buttons["reach-line"]
            XCTAssertTrue(line.waitForExistence(timeout: 20), "\(name): Today has no reach line")
            XCTAssertTrue(line.label.localizedCaseInsensitiveContains(says), "\(name): the line says \(line.label)")
            sleep(1)
            shot("reach-\(name)-today")
            line.tap()
            let sheet = app.otherElements["reach-sheet"]
            XCTAssertTrue(sheet.waitForExistence(timeout: 10), "\(name): the sheet didn't open")
            XCTAssertTrue(contains("What to check", in: app).exists, "\(name): no checklist")
            XCTAssertTrue(contains("runs on", in: app).exists, "\(name): no reminder that it runs on the Mac")
            let fixButton = app.buttons["reach-fix"]
            if let fix {
                XCTAssertTrue(fixButton.exists, "\(name): no fix button")
                XCTAssertEqual(fixButton.label, fix, "\(name)")
            } else {
                XCTAssertFalse(fixButton.exists, "\(name): a fix button where there's none")
            }
            XCTAssertTrue(app.buttons["reach-retry"].exists, "\(name): no Try again")
            sleep(1)
            shot("reach-\(name)-sheet")
        }
    }

    func testTurnOnConnectOpensYourMac() throws {
        let app = launch(["INLOOP_MAC": "cellular"])
        let line = app.buttons["reach-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 20))
        line.tap()
        let fix = app.buttons["reach-fix"]
        XCTAssertTrue(fix.waitForExistence(timeout: 10))
        fix.tap()
        XCTAssertTrue(app.switches.firstMatch.waitForExistence(timeout: 10), "Your Mac's Connect switch isn't there")
        sleep(1)
        shot("reach-cellular-yourmac")
    }

    func testLoopPageAndMeetNowSayWhy() throws {
        // Today's hero: where Meet now would be.
        var app = launch(["INLOOP_MAC": "closed"])
        let field = app.buttons["reach-field-line"]
        XCTAssertTrue(field.waitForExistence(timeout: 20), "Today's hero doesn't say why there's no Meet now")
        XCTAssertTrue(field.label.contains("In the Loop is closed"), field.label)
        // A loop page: its freshness line opens the sheet too.
        app = launch(["INLOOP_MAC": "closed", "INLOOP_SHOW": "loop:crumb"])
        let fresh = app.buttons["loop-freshness"]
        XCTAssertTrue(fresh.waitForExistence(timeout: 20), "The loop page has no line")
        sleep(1)
        shot("reach-closed-loop")
        fresh.tap()
        XCTAssertTrue(app.otherElements["reach-sheet"].waitForExistence(timeout: 10))
    }
}
