import XCTest

/// You › Developer › Voice lab (ADR-073) on the fixture Mac: reached by taps from You, a Mac
/// voice plays (the fixture Mac answers with silence) and shows how long its first line took, a
/// score sticks, and "Use this voice" moves "In use" between the Mac's voices and this iPhone's.
final class VoiceLabTests: XCTestCase {
    private var app: XCUIApplication { XCUIApplication(bundleIdentifier: "com.intheloop.ios") }

    override func setUp() {
        continueAfterFailure = false
    }

    func testTheVoiceLabsButtons() throws {
        let app = self.app
        app.terminate()
        app.launchEnvironment = ["INLOOP_FIXTURES": "1", "INLOOP_TAB": "you"]
        app.launch()

        // You › Developer › Voice lab, by taps.
        let developer = app.buttons["you-developer"]
        scrollTo(developer, in: app)
        developer.tap()
        let lab = app.buttons["developer-voicelab"]
        XCTAssertTrue(lab.waitForExistence(timeout: 5))
        lab.tap()

        // A Mac voice: play, wait for its first line, and its time shows.
        let play = app.buttons["lab-play-mac:am_michael"]
        XCTAssertTrue(play.waitForExistence(timeout: 8), "the Mac's voices are listed")
        play.tap()
        let timed = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'first line in'")).firstMatch
        XCTAssertTrue(timed.waitForExistence(timeout: 8), "the first line's time shows")
        XCTAssertEqual(app.buttons["lab-play-mac:am_michael"].label, "Stop Michael")
        app.buttons["lab-play-mac:am_michael"].tap()
        XCTAssertEqual(app.buttons["lab-play-mac:am_michael"].label, "Play Michael")
        shot("1-mac-voices")

        // A score.
        let four = app.buttons["lab-rate-mac:am_michael-4"]
        four.tap()
        XCTAssertTrue(four.isSelected)
        XCTAssertFalse(app.buttons["lab-rate-mac:am_michael-5"].isSelected)

        // Choose Michael (the fixture Mac starts on Heart).
        app.buttons["lab-use-mac:am_michael"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["lab-inuse-mac:am_michael"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["lab-use-mac:af_heart"].exists)

        // One of this iPhone's voices: it's then in use, and no Mac voice is.
        let phoneUse = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'lab-use-iphone:'")).firstMatch
        scrollTo(phoneUse, in: app)
        let id = phoneUse.identifier.replacingOccurrences(of: "lab-use-", with: "")
        phoneUse.tap()
        XCTAssertTrue(app.descendants(matching: .any)["lab-inuse-\(id)"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any)["lab-inuse-mac:am_michael"].exists)
        shot("2-iphone-voices")

        // Its play button plays this iPhone's voice, and stops.
        let phonePlay = app.buttons["lab-play-\(id)"]
        scrollTo(phonePlay, in: app)
        phonePlay.tap()
        XCTAssertTrue(phonePlay.label.hasPrefix("Stop"))
        phonePlay.tap()
        XCTAssertTrue(app.buttons["lab-play-\(id)"].label.hasPrefix("Play"))

        // Personal Voice: asked for only from its own button, if iOS hasn't been asked yet.
        let allow = app.buttons["lab-personal-allow"]
        scrollTo(allow, in: app, tries: 3)
        if allow.exists { XCTAssertTrue(allow.isHittable) }
        shot("3-personal-voice")
    }

    /// A screenshot kept with the results (`xcresulttool export attachments`).
    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    /// Against a real Mac service (skipped without INLOOP_PAIR, a link from
    /// `INLOOP_HOME=<throwaway> inloop phone --pair Simulator --port <n>`): each of the Mac's
    /// natural voices really plays, made by Kokoro on the Mac, and says how long it took.
    func testTheMacsVoicesLive() throws {
        let env = ProcessInfo.processInfo.environment
        guard let link = env["INLOOP_PAIR"], !link.isEmpty else { throw XCTSkip("No INLOOP_PAIR: no live Mac to talk to.") }
        let app = self.app
        app.terminate()
        app.launchEnvironment = ["INLOOP_PAIR": link, "INLOOP_TAB": "you", "INLOOP_YOU": "voicelab"]
        app.launch()
        for voice in ["af_heart", "am_michael", "bf_emma"] {
            let play = app.buttons["lab-play-mac:\(voice)"]
            XCTAssertTrue(play.waitForExistence(timeout: 60), "\(voice) is listed")
            play.tap()
            // Playing once the first line arrived (a Mac that hasn't spoken yet loads its voice
            // first); a spinner meanwhile has the same Stop label, so wait for the timing too.
            let timed = app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'first line in'"))
            let deadline = Date().addingTimeInterval(45)
            while Date() < deadline, !(timed.count > 0 && app.buttons["lab-play-mac:\(voice)"].label.hasPrefix("Stop")) {
                usleep(250_000)
            }
            XCTAssertTrue(app.buttons["lab-play-mac:\(voice)"].label.hasPrefix("Stop"), "\(voice) arrived and plays")
            XCTAssertNil(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'didn'")).allElementsBoundByIndex.first { $0.label.contains("come through") })
            if let dir = env["INLOOP_SHOTS"] {
                let png = XCUIScreen.main.screenshot().pngRepresentation
                try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
                try? png.write(to: URL(fileURLWithPath: dir).appending(path: "live-voicelab-\(voice).png"))
            }
            sleep(4)
        }
        app.buttons["lab-rate-mac:bf_emma-5"].tap()
        sleep(2)
    }

    private func scrollTo(_ e: XCUIElement, in app: XCUIApplication, tries: Int = 6) {
        var n = 0
        while !(e.exists && e.isHittable), n < tries {
            app.swipeUp()
            n += 1
        }
    }
}
