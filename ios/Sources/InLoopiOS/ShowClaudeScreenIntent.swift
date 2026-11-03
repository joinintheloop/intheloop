import AppIntents
import InLoopKit
import UniformTypeIdentifiers

/// "Show Claude my screen" (ADR-081): one screenshot, into the meeting that's on now. An app
/// can't take a picture of another app's screen, and shouldn't: Shortcuts' own "Take Screenshot"
/// does, when the person presses the button they set up, and hands the picture to this action.
/// Then the Action button, Back Tap or a Control Center control runs that Shortcut.
///
/// It runs in the app's process without opening it. During a meeting on this iPhone the app is
/// running anyway (the call's audio keeps it alive), so the screenshot goes at once and the
/// person stays in the app they were showing.
struct ShowClaudeScreenIntent: AppIntent {
    static let title: LocalizedStringResource = "Show Claude my screen"
    static let description = IntentDescription(
        "Sends one screenshot into the meeting that's on now, so Claude can see it and point at it. Use it after Take Screenshot. Claude sees your screen only when you send a screenshot or share it.",
        categoryName: "Meetings")
    static let openAppWhenRun = false

    @Parameter(title: "Screenshot", description: "The picture to show Claude, usually from Take Screenshot.",
               supportedContentTypes: [.image])
    var screenshot: IntentFile

    @Parameter(title: "Note", description: "Optional: what you want Claude to look at.")
    var note: String?

    static var parameterSummary: some ParameterSummary {
        Summary("Show Claude \(\.$screenshot)") { \.$note }
    }

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let model = ScreenRelay.model else { throw ScreenProblem.noMeeting }
        if let problem = await model.sendScreen(screenshot.data, from: .shortcut, note: note) { throw problem }
        return .result(dialog: "Claude can see it now.")
    }
}

/// The action under the app's name in Shortcuts, and in the Action button's and Control
/// Center's lists of shortcuts, with no setup. Its picture has to come from somewhere, so the
/// one-press version is a two-step Shortcut (ScreenSetup.swift walks through it).
struct InLoopShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: ShowClaudeScreenIntent(),
                    phrases: ["Show my screen in \(.applicationName)",
                              "Share my screen with \(.applicationName)"],
                    shortTitle: "Show Claude my screen",
                    systemImageName: "rectangle.on.rectangle")
    }

    static let shortcutTileColor: ShortcutTileColor = .teal
}

extension AppModel {
    /// `INLOOP_SHOW=meeting-screen` (fixtures): the intent run as the Shortcut runs it, with the
    /// fixture's screenshot in place of Take Screenshot's.
    func showFixtureScreen() async {
        guard let dir = Bundle.main.url(forResource: "Fixtures", withExtension: nil),
              let data = try? Data(contentsOf: dir.appending(path: "demo/screen.jpg")) else { return }
        let intent = ShowClaudeScreenIntent()
        intent.screenshot = IntentFile(data: data, filename: "screenshot.jpg", type: .jpeg)
        do {
            _ = try await intent.perform()
        } catch {
            dispatch(.meetingProblem(error.localizedDescription))
        }
    }
}
