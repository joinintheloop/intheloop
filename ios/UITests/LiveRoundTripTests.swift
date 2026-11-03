import XCTest

/// The iPhone against a real Mac service, end to end (preview v5): pair from a link, each tab,
/// New loop from Today (it makes a real loop), a moodboard, then Unpair. Skipped unless
/// INLOOP_PAIR is set (pass TEST_RUNNER_INLOOP_PAIR to xcodebuild) with a link from
/// `INLOOP_HOME=<throwaway> inloop phone --pair Simulator --port <n>`. Never point it at a real
/// home: it creates a loop there. Screenshots go to INLOOP_SHOTS, as in TodayWiringTests.
final class LiveRoundTripTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment

    override func setUp() { continueAfterFailure = false }

    private func shot(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let a = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        if let dir = env["INLOOP_SHOTS"] {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? png.write(to: URL(fileURLWithPath: dir).appending(path: "live-\(name).png"))
        }
    }

    func testRoundTrip() throws {
        guard let link = env["INLOOP_PAIR"], !link.isEmpty else { throw XCTSkip("No INLOOP_PAIR: no live Mac to talk to.") }
        let app = XCUIApplication(bundleIdentifier: "com.intheloop.ios")
        app.terminate()
        app.launchEnvironment = ["INLOOP_PAIR": link]
        app.launch()

        // Today, from the Mac.
        let connected = app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'Connected to'")).firstMatch
        XCTAssertTrue(connected.waitForExistence(timeout: 60), "Today never connected")
        sleep(2)
        shot("today")

        let tabs = app.tabBars.firstMatch
        tabs.buttons["Loops"].tap()
        sleep(3)
        shot("loops")
        tabs.buttons["Moodboard"].tap()
        let account = app.buttons["board-account"]
        XCTAssertTrue(account.waitForExistence(timeout: 30), "The Moodboard tab didn't load from the Mac")
        shot("moodboard")
        account.tap()
        sleep(4)
        shot("board")
        tabs.buttons["You"].tap()
        XCTAssertTrue(app.staticTexts["About me"].waitForExistence(timeout: 30), "You didn't load Settings from the Mac")
        shot("you")

        // New loop from Today: a real loop on the Mac.
        tabs.buttons["Today"].tap()
        let newLoop = app.buttons["today-new-loop"]
        XCTAssertTrue(newLoop.waitForExistence(timeout: 15), "Today has no New loop")
        for _ in 0..<6 where !newLoop.isHittable { app.swipeUp() }
        newLoop.tap()
        let about = app.descendants(matching: .any)["new-loop-about"]
        XCTAssertTrue(about.waitForExistence(timeout: 20), "New loop didn't open")
        about.tap()
        about.typeText("A round trip from the simulator")
        let next = app.buttons["new-loop-next"]
        XCTAssertTrue(next.waitForExistence(timeout: 30))
        // Enabled once the Mac's catalog is here.
        let until = Date().addingTimeInterval(30)
        while !next.isEnabled, Date() < until { usleep(500_000) }
        XCTAssertTrue(next.isEnabled, "New loop's Next never enabled (no catalog from the Mac?)")
        next.tap()
        let skip = app.buttons["Decide in the first meeting"]
        XCTAssertTrue(skip.waitForExistence(timeout: 15))
        skip.tap()
        let create = app.buttons["new-loop-create"]
        XCTAssertTrue(create.waitForExistence(timeout: 15))
        shot("newloop-create")
        create.tap()
        XCTAssertTrue(app.buttons["segment-work"].waitForExistence(timeout: 60), "The new loop's page didn't open")
        sleep(2)
        shot("newloop-made")

        // Unpair, the way a person would: You › your Mac › Unpair.
        app.navigationBars.buttons.firstMatch.tap()
        tabs.buttons["You"].tap()
        let mac = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Connected'")).firstMatch
        XCTAssertTrue(mac.waitForExistence(timeout: 15))
        mac.tap()
        let unpair = app.buttons["Unpair this iPhone"]
        XCTAssertTrue(unpair.waitForExistence(timeout: 15))
        for _ in 0..<4 where !unpair.isHittable { app.swipeUp() }
        unpair.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "label == 'Unpair'")).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        confirm.tap()
        sleep(6)
        shot("unpaired")
    }
}
