import InLoopKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// "Save to In the Loop" in iOS's share sheet (ADR-057). It reads what was shared (a picture, a
/// web page or link, some text), shows the Save sheet, and writes the save to the App Group's
/// drop folder. It never talks to the Mac: the app picks the save up and delivers it, over the
/// Wi-Fi or Connect, exactly once. So saving is instant, Mac awake or not.
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(Theme.paper)
        let host = UIHostingController(rootView: ShareRoot(
            load: { [weak self] in await self?.readShared() },
            finish: { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) },
            cancel: { [weak self] in
                self?.extensionContext?.cancelRequest(withError: NSError(domain: "com.intheloop.ios.share", code: NSUserCancelledError))
            }))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }

    /// The first thing shared that In the Loop can keep: a picture, then a link, then text.
    private func readShared() async -> SaveDraft? {
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        let providers = items.flatMap { $0.attachments ?? [] }
        // Safari's page title, when it gives one.
        let title = items.lazy.compactMap { $0.attributedContentText?.string ?? $0.attributedTitle?.string }
            .first { !$0.isEmpty && !$0.hasPrefix("http") }
        for p in providers where p.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
            if let data = await Self.imageData(p) { return .image(data) }
        }
        for p in providers where p.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            if let url = await Self.url(p), url.scheme?.hasPrefix("http") == true {
                return .link(url.absoluteString, title: title)
            }
        }
        for p in providers where p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            if let text = await Self.text(p), !text.isEmpty {
                // A bare link shared as text is a link.
                if let u = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), u.scheme?.hasPrefix("http") == true {
                    return .link(u.absoluteString, title: title)
                }
                return .note(text)
            }
        }
        return nil
    }

    private static func imageData(_ p: NSItemProvider) async -> Data? {
        await withCheckedContinuation { c in
            // A file, not data: a big photo stays on disk until ImageIO reads only what it needs.
            _ = p.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
                if let url, let d = try? Data(contentsOf: url) { c.resume(returning: d); return }
                // Some apps (a screenshot's editor) hand over an image object instead.
                p.loadItem(forTypeIdentifier: UTType.image.identifier) { item, _ in
                    switch item {
                    case let d as Data: c.resume(returning: d)
                    case let u as URL: c.resume(returning: try? Data(contentsOf: u))
                    case let i as UIImage: c.resume(returning: i.pngData())
                    default: c.resume(returning: nil)
                    }
                }
            }
        }
    }

    private static func url(_ p: NSItemProvider) async -> URL? {
        await withCheckedContinuation { c in
            p.loadItem(forTypeIdentifier: UTType.url.identifier) { item, _ in
                c.resume(returning: (item as? URL) ?? (item as? NSURL).map { $0 as URL } ?? (item as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) })
            }
        }
    }

    private static func text(_ p: NSItemProvider) async -> String? {
        await withCheckedContinuation { c in
            p.loadItem(forTypeIdentifier: UTType.plainText.identifier) { item, _ in
                c.resume(returning: (item as? String) ?? (item as? Data).flatMap { String(data: $0, encoding: .utf8) })
            }
        }
    }
}

/// The extension's screen: the Save sheet once what was shared is read, then a moment of "Saved".
private struct ShareRoot: View {
    let load: () async -> SaveDraft?
    let finish: () -> Void
    let cancel: () -> Void

    @State private var draft: SaveDraft?
    @State private var loaded = false
    @State private var saved = false
    /// ADR-081: a meeting is on, so a picture can go to it instead of a moodboard.
    @State private var sentToMeeting = false
    @State private var savingInstead = false
    private let shared = SharedLoops.load()
    private let meeting = LiveMeetingMark.load()

    var body: some View {
        Group {
            if sentToMeeting {
                SavedMark(title: "Sent to your meeting", subtitle: "It\u{2019}s on the stage for Claude in a moment.")
            } else if let draft, draft.kind == .image, let meeting, meeting.takesScreens != false, !savingInstead {
                ShowInMeetingChoice(meeting: meeting, image: draft.imageData,
                                    show: { await showInMeeting(draft) }, save: { savingInstead = true }, cancel: cancel)
            } else if saved {
                SavedMark(subtitle: shared?.mac == nil ? "It goes to your Mac once In the Loop is paired." : "In the Loop sends it to your Mac.")
            } else if shared?.takesSaves == false {
                VStack(spacing: 14) {
                    Text("\(shared?.mac ?? "Your Mac") needs the newest In the Loop to take saves.")
                        .font(.headline).foregroundStyle(Theme.ink).multilineTextAlignment(.center)
                    Button("Close", action: cancel).buttonStyle(QuietButtonStyle()).frame(maxWidth: 200)
                }
                .padding(30)
            } else if let draft {
                SaveSheet(draft: draft, loops: shared?.loops ?? [], from: .share, macName: shared?.mac,
                          onCancel: cancel, onSave: store)
            } else if loaded {
                VStack(spacing: 14) {
                    Text("In the Loop can save pictures, links and text.").font(.headline).foregroundStyle(Theme.ink)
                    Button("Close", action: cancel).buttonStyle(QuietButtonStyle()).frame(maxWidth: 200)
                }
                .padding(30)
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.paper.ignoresSafeArea())
        .task {
            draft = await load()
            loaded = true
        }
    }

    /// Into the live meeting (ADR-081): the app, running for the call, sends it on the Darwin
    /// notification; otherwise when it next comes to the front, if it's still fresh.
    private func showInMeeting(_ draft: SaveDraft) async -> String? {
        guard let data = draft.imageData,
              let jpeg = SaveImage.jpeg(from: data, maxBytes: ScreenLimits.lanBytes, maxPixel: ScreenLimits.pixels) else {
            return ScreenProblem.notAPicture.errorDescription
        }
        guard let drop = ScreenDrop.shared() else { return "Open In the Loop once, then try again." }
        do {
            try drop.put(jpeg, PendingScreen(from: .share))
        } catch {
            return "This iPhone couldn\u{2019}t keep it. Free up some space and try again."
        }
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(),
                                             CFNotificationName(ScreenDrop.notification as CFString), nil, nil, true)
        withAnimation(.easeOut(duration: 0.2)) { sentToMeeting = true }
        try? await Task.sleep(for: .milliseconds(900))
        finish()
        return nil
    }

    private func store(_ save: MoodboardSave, _ image: Data?) async -> String? {
        guard let drop = SaveDrop.shared() else { return "Open In the Loop once, then try again." }
        do {
            try drop.put(save, image: image)
        } catch {
            return "This iPhone couldn\u{2019}t keep it. Free up some space and try again."
        }
        withAnimation(.easeOut(duration: 0.2)) { saved = true }
        try? await Task.sleep(for: .milliseconds(900))
        finish()
        return nil
    }
}

/// A picture shared while a meeting is on (ADR-081): show it to Claude now, or save it to a
/// moodboard as usual.
private struct ShowInMeetingChoice: View {
    let meeting: LiveMeetingMark
    let image: Data?
    let show: () async -> String?
    let save: () -> Void
    let cancel: () -> Void
    @State private var sending = false
    @State private var problem: String?

    var body: some View {
        VStack(spacing: 18) {
            if let image, let preview = SaveImage.preview(from: image, maxPixel: 600) {
                Image(uiImage: UIImage(cgImage: preview)).resizable().scaledToFit()
                    .frame(maxHeight: 260)
                    .clipShape(.rect(cornerRadius: 14, style: .continuous))
                    .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
                    .accessibilityLabel("The picture you're sharing")
            }
            VStack(spacing: 6) {
                Text("Show Claude in your meeting?")
                    .font(Theme.heading(.title3)).foregroundStyle(Theme.ink).multilineTextAlignment(.center)
                Text(meeting.title.map { "It goes on the stage in \($0), for Claude to see and point at." }
                     ?? "It goes on the stage, for Claude to see and point at.")
                    .font(.subheadline).foregroundStyle(Theme.ink2).multilineTextAlignment(.center)
            }
            if let problem { Text(problem).font(.footnote).foregroundStyle(Theme.red) }
            VStack(spacing: 10) {
                Button {
                    sending = true
                    Task { problem = await show(); sending = false }
                } label: {
                    if sending { ProgressView().tint(Theme.onPine) } else { Text("Show Claude") }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(sending)
                .accessibilityIdentifier("share-show-claude")
                Button("Save to moodboard instead", action: save).buttonStyle(QuietButtonStyle())
                    .accessibilityIdentifier("share-save-instead")
                Button("Cancel", action: cancel).font(.subheadline).foregroundStyle(Theme.ink3)
            }
            Text("Claude sees your screen only when you send a screenshot or share it.")
                .font(.footnote).foregroundStyle(Theme.ink3).multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: 480)
    }
}
