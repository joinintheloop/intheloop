import XCTest

/// Every button keeps its own accessibility name (identifier). In SwiftUI an identifier set on a
/// stack or a whole page is copied onto everything inside it unless that view is marked
/// `.accessibilityElement(children: .contain)`, and the copy replaces each button's own: "Start the
/// first meeting" after Create, the mic guide and the empty Work tab were reachable by sight only
/// (Nov 1). This opens each screen on the fixture Mac (`INLOOP_FIXTURES=1`) and fails when a button
/// shares its identifier with text or a container, the mark of a copied one. The findings also go
/// to INLOOP_SHOTS/accessibility-names.txt (TEST_RUNNER_INLOOP_SHOTS for xcodebuild).
final class AccessibilityNamesTests: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private var app: XCUIApplication { XCUIApplication(bundleIdentifier: "com.intheloop.ios") }

    /// The screens: Today, each tab and its pages, New loop's steps, the meeting's states, and the
    /// sheets. Each is a launch environment (see Launch.swift, NewLoopLaunch, YouLaunch, MoodRoute).
    private let screens: [(String, [String: String])] = [
        ("today", [:]),
        ("today-sharecard", ["INLOOP_SHOW": "sharecard"]),
        ("loops", ["INLOOP_TAB": "loops"]),
        ("loop", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "loop:crumb"]),
        ("loop-charter", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "charter:crumb"]),
        // ADR-084: the work library across loops, and searched.
        ("work-library", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "library"]),
        ("work-library-search", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "library:deck"]),
        ("loop-charter-edit", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "charter-edit:crumb"]),
        ("new-loop", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new"]),
        ("new-role", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-role"]),
        ("new-step", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-step"]),
        ("new-involve", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-involve"]),
        ("new-review", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-review"]),
        ("new-made", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-create"]),
        ("moodboards", ["INLOOP_TAB": "moodboard"]),
        ("board", ["INLOOP_TAB": "moodboard", "INLOOP_MOOD": "board:crumb"]),
        ("board-account", ["INLOOP_TAB": "moodboard", "INLOOP_MOOD": "board:account"]),
        ("mood-inbox", ["INLOOP_TAB": "moodboard", "INLOOP_MOOD": "inbox"]),
        ("you", ["INLOOP_TAB": "you"]),
        ("you-aboutme", ["INLOOP_TAB": "you", "INLOOP_YOU": "aboutme"]),
        ("you-memories", ["INLOOP_TAB": "you", "INLOOP_YOU": "memories"]),
        ("you-voice", ["INLOOP_TAB": "you", "INLOOP_YOU": "voice"]),
        ("you-host", ["INLOOP_TAB": "you", "INLOOP_YOU": "host"]),
        ("you-mac", ["INLOOP_TAB": "you", "INLOOP_YOU": "mac"]),
        ("you-about", ["INLOOP_TAB": "you", "INLOOP_YOU": "about"]),
        ("you-developer", ["INLOOP_TAB": "you", "INLOOP_YOU": "developer"]),
        ("you-voicelab", ["INLOOP_TAB": "you", "INLOOP_YOU": "voicelab"]),
        ("ready", ["INLOOP_SHOW": "ready", "INLOOP_PERMS": "both-off"]),
        ("prejoin", ["INLOOP_SHOW": "prejoin", "INLOOP_PERMS": "not-asked"]),
        ("meeting", ["INLOOP_SHOW": "meeting", "INLOOP_PERMS": "allowed"]),
        ("meeting-mic-off", ["INLOOP_SHOW": "meeting", "INLOOP_PERMS": "mic-off"]),
        ("meeting-guide", ["INLOOP_SHOW": "meeting-guide", "INLOOP_PERMS": "mic-off"]),
        ("meeting-chat", ["INLOOP_SHOW": "meeting-chat"]),
        ("meeting-decision", ["INLOOP_SHOW": "decision"]),
        ("meeting-after", ["INLOOP_SHOW": "after"]),
        // A meeting run from the phone, with the mic off: the banner rather than the quiet line.
        ("phone-meeting-mic-off", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-meet", "INLOOP_PERMS": "mic-off"]),
        // Run from the phone and muted at the start: the notice above the mic.
        ("phone-meeting-muted", ["INLOOP_TAB": "loops", "INLOOP_LOOPS": "new-meet", "INLOOP_PERMS": "allowed"]),
        ("braindump", ["INLOOP_SHOW": "braindump"]),
        ("braindump-review", ["INLOOP_SHOW": "braindump-review"]),
        ("save-photo", ["INLOOP_SHOW": "save-photo"]),
        ("save-link", ["INLOOP_SHOW": "save-link"]),
        // ADR-074: out of reach, the lines that open "Can't reach your Mac", and the sheet.
        ("reach-today", ["INLOOP_MAC": "cellular"]),
        ("reach-sheet", ["INLOOP_MAC": "nolocal", "INLOOP_SHOW": "reach"]),
        ("reach-loop", ["INLOOP_MAC": "closed", "INLOOP_SHOW": "loop:crumb"]),
        ("reach-new-loop", ["INLOOP_MAC": "asleep", "INLOOP_TAB": "loops", "INLOOP_LOOPS": "new"]),
        ("reach-you", ["INLOOP_MAC": "asleep", "INLOOP_TAB": "you"]),
    ]

    func testEveryButtonKeepsItsName() throws {
        var findings: [String] = []
        // INLOOP_SCREENS (TEST_RUNNER_INLOOP_SCREENS for xcodebuild): only the screens whose name
        // has it, e.g. "work-library", for a quick check of one change on a busy Mac.
        let only = env["INLOOP_SCREENS"].map { $0.split(separator: ",").map(String.init) }
        for (name, extra) in screens where only.map({ $0.contains { name.contains($0) } }) ?? true {
            let app = self.app
            app.terminate()
            app.launchEnvironment = ["INLOOP_FIXTURES": "1"].merging(extra) { _, b in b }
            app.launch()
            // The fixture Mac answers in under a second; New loop's Create and the phone's
            // meeting take a few more.
            sleep(extra["INLOOP_LOOPS"] == "new-meet" || extra["INLOOP_LOOPS"] == "new-create" ? 10 : 6)
            let found = Self.copiedNames(app.debugDescription)
            findings += found.map { "\(name): \($0)" }
        }
        if let dir = env["INLOOP_SHOTS"] {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? (findings.joined(separator: "\n") + "\n").write(toFile: dir + "/accessibility-names.txt", atomically: true, encoding: .utf8)
        }
        XCTAssertTrue(findings.isEmpty, "Buttons whose name was replaced by a container's:\n" + findings.joined(separator: "\n"))
    }

    /// Identifiers on a button and also on text or a picture: a copied name, since a button's own
    /// identifier never reaches its label's text. A toolbar's wrapper (Other) carrying its button's
    /// identifier is how toolbars are drawn, and a row read as one (`.combine`) is a button with its
    /// inner button's identifier; both are left alone.
    static func copiedNames(_ tree: String) -> [String] {
        let line = try! NSRegularExpression(pattern: #"^\s*(\w+), 0x[0-9a-f]+, \{\{[^}]*\}, \{[^}]*\}\}, identifier: '([^']+)'(?:, label: '([^']*)')?"#)
        var types: [String: Set<String>] = [:]
        var labels: [String: [String]] = [:]
        var order: [String] = []
        for l in tree.split(separator: "\n").map(String.init) {
            let ns = l as NSString
            guard let m = line.firstMatch(in: l, range: NSRange(location: 0, length: ns.length)) else { continue }
            let type = ns.substring(with: m.range(at: 1)), id = ns.substring(with: m.range(at: 2))
            let label = m.range(at: 3).location == NSNotFound ? "" : ns.substring(with: m.range(at: 3))
            if types[id] == nil { order.append(id) }
            types[id, default: []].insert(type)
            if type == "Button" { labels[id, default: []].append(label) }
        }
        return order.compactMap { id in
            guard let t = types[id], t.contains("Button") else { return nil }
            guard !t.isDisjoint(with: ["StaticText", "Image"]) else { return nil }
            return "'\(id)' is on \(t.sorted().joined(separator: ", ")); its buttons: \(labels[id]!.map { "\"\($0)\"" }.joined(separator: ", "))"
        }
    }
}
