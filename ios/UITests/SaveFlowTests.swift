import XCTest

/// Drives "Save to In the Loop" the way a person would, for screenshots and a live check
/// (ADR-057): Safari → Share → In the Loop, and the app's own Save button. Not part of the
/// package tests: it needs a simulator with the app installed and, for the live run, a Mac
/// (`inloop phone`) the app is paired with. Screenshots go to INLOOP_SHOTS (pass it as
/// TEST_RUNNER_INLOOP_SHOTS to xcodebuild); INLOOP_SHARE_URL is the page to share.
final class SaveFlowTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private var app: XCUIApplication { XCUIApplication(bundleIdentifier: "com.intheloop.ios") }

    override func setUp() { continueAfterFailure = false }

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

    private func first(_ candidates: [XCUIElement], timeout: TimeInterval = 10) -> XCUIElement? {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if let e = candidates.first(where: { $0.exists && $0.isHittable }) { return e }
            usleep(250_000)
        }
        return nil
    }

    /// Safari → Share → In the Loop → (a loop, if given) → Save; then the app delivers it.
    func testShareFromSafari() throws {
        let url = URL(string: env["INLOOP_SHARE_URL"] ?? "https://en.wikipedia.org/wiki/Bakery")!
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.launch()
        XCUIDevice.shared.system.open(url)
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15))
        sleep(6) // the page loads
        // Safari's Share button: behind its "…" menu since iOS 26, in the bar before.
        let more = safari.buttons.matching(identifier: "MoreMenuButton").firstMatch
        if more.waitForExistence(timeout: 60) {
            more.tap()
            let share = safari.buttons.matching(NSPredicate(format: "label == 'Share' OR identifier == 'ShareButton'")).firstMatch
            XCTAssertTrue(share.waitForExistence(timeout: 60), safari.debugDescription)
            share.tap()
        } else {
            safari.buttons.matching(identifier: "ShareButton").firstMatch.tap()
        }
        // The share sheet runs outside Safari's own views; look everywhere.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let candidates = [safari, springboard].flatMap { root in
            [root.cells["In the Loop"], root.buttons["In the Loop"], root.staticTexts["In the Loop"]]
        }
        var ours = first(candidates, timeout: 60)
        if ours == nil {
            // New extensions can sit past the end of the row.
            for _ in 0..<4 where ours == nil {
                safari.collectionViews.firstMatch.swipeLeft()
                ours = first(candidates, timeout: 2)
            }
        }
        shot("01-safari-share-sheet")
        try XCTUnwrap(ours, "In the Loop isn't in the share sheet:\n\(safari.debugDescription)").tap()
        // The extension's sheet.
        let save = try XCTUnwrap(first([safari.buttons["save-confirm"], springboard.buttons["save-confirm"]], timeout: 90),
                                 "No Save sheet:\n\(safari.debugDescription)")
        sleep(1)
        shot("02-share-extension-sheet")
        if let loop = env["INLOOP_SHARE_LOOP"],
           let row = first([safari.buttons["target-\(loop)"], springboard.buttons["target-\(loop)"]], timeout: 3) {
            row.tap()
            shot("03-share-extension-target")
        }
        if let note = env["INLOOP_SHARE_NOTE"], let field = first([safari.textFields["Why I saved this, optional"], safari.textViews["Why I saved this, optional"]], timeout: 2) {
            field.tap()
            field.typeText(note)
        }
        save.tap()
        sleep(1)
        shot("04-share-extension-saved")
        sleep(2)
        // The app picks it up and sends it to the Mac.
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
        let toast = app.descendants(matching: .any)["saved-toast"]
        XCTAssertTrue(toast.waitForExistence(timeout: 120), app.debugDescription)
        sleep(3)
        shot("05-app-saved-from-share")
    }

    /// The app's own Save: the menu, a note, the sheet, and "Saved".
    func testSaveInApp() throws {
        app.launch() // fresh, with nothing left open from an earlier run
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
        let menu = try XCTUnwrap(first([app.buttons["save-menu"], app.buttons["Save"]], timeout: 60), app.debugDescription)
        menu.tap()
        sleep(1)
        shot("06-app-save-menu")
        try XCTUnwrap(first([app.buttons["Write a note"]], timeout: 30), app.debugDescription).tap()
        let field = try XCTUnwrap(first([app.textViews["Note"], app.textFields["Note"]], timeout: 30), app.debugDescription)
        field.tap()
        field.typeText(env["INLOOP_SAVE_NOTE"] ?? "Warm, hand-drawn, never twee.")
        shot("07-app-save-note")
        try XCTUnwrap(first([app.buttons["save-confirm"]], timeout: 30)).tap()
        XCTAssertTrue(app.descendants(matching: .any)["saved-toast"].waitForExistence(timeout: 60), app.debugDescription)
        sleep(3)
        shot("08-app-saved")
    }
}
