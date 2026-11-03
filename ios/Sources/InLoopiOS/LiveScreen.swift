import InLoopKit
import ReplayKit
import SwiftUI
import UIKit

private let log = PhoneLogger(.screen)

/// Sharing your screen live in a meeting on this phone (ADR-088). iOS's broadcast extension
/// (`InLoopBroadcast`) keeps the latest frame in the App Group; this reads it once a second while
/// the call is on, and `LiveFramePicker` decides what Claude sees: the frame when you start
/// talking and, if the screen changed a lot, the one when you finish (with your words); a new
/// screen that settled between turns (with your next line, or alone when Claude is idle); and
/// the latest when Claude asks. Each goes through ADR-081's `meeting:screen`, so it's on the stage
/// as "Your screen" on both sides and in Claude's turn as a picture.
///
/// The app keeps running in the background during the call (the `audio` mode, ADR-051), with the
/// meeting in picture in picture, so this keeps reading while you're in the app you're testing.
@MainActor @Observable
final class LiveScreen {
    /// A share is running and fresh (the extension wrote within `LiveLimits.staleAfter`).
    private(set) var sharing = false
    /// Frames Claude has been sent in this share.
    private(set) var sent = 0

    @ObservationIgnored weak var model: AppModel?
    @ObservationIgnored private var picker = LiveFramePicker()
    @ObservationIgnored private let folder = LiveShareFolder.shared()
    /// The bytes of the frames chosen before they're sent (the extension overwrites its one file).
    @ObservationIgnored private var startBytes: (seq: Int, data: Data)?
    @ObservationIgnored private var queuedBytes: (seq: Int, data: Data)?
    @ObservationIgnored private var poll: Task<Void, Never>?
    @ObservationIgnored private var warnings = 0
    @ObservationIgnored private var since: Date?
    /// Stop was asked: a status still saying "on" from before it isn't a new share.
    @ObservationIgnored private var stopAsked: Date?
    @ObservationIgnored private var sending = false

    /// What the person is told about a live share, the same everywhere.
    enum Words {
        static let chip = "Sharing your screen"
        static let start = "Share your screen"
        static let stop = "Stop sharing"
        static let sees = "Claude sees your screen when you talk, when it changes, or when it asks."
        static let everything = "Notifications and other apps show too. iOS hides passwords as you type them."
        static let kept = "Only the pictures Claude sees go to your Mac, kept with this loop. Nothing else is recorded."
        static let ends = "Stop any time here or with the red indicator at the top of the screen. Sharing also stops when the meeting ends or pauses."
    }

    /// The screen is worth watching: the person is in another app (the one they're testing).
    /// With In the Loop in front, the screen is the meeting itself. Fixture runs pretend.
    private var watching: Bool {
        guard let model else { return false }
        return model.launch.fixtures || !model.inFront
    }

    // MARK: Following the call

    /// The call started or ended (from `syncScreenShare`): read the share while it's on.
    func follow(inCall: Bool) {
        if inCall, poll == nil {
            poll = Task { [weak self] in
                while !Task.isCancelled {
                    self?.refresh()
                    try? await Task.sleep(for: .seconds(1))
                }
            }
        } else if !inCall, let p = poll {
            p.cancel()
            poll = nil
            if sharing { stop(because: "the meeting ended") }
        }
    }

    /// Reads the extension's status: started, stopped, a new frame, a memory warning, and
    /// whether to send a quiet "screen changed" now.
    func refresh(now: Date = .now) {
        guard let folder else { return }
        let status = folder.status()
        // After a Stop, the status of the share that's ending doesn't count; a new one does.
        let live = status.map { st in st.isLive(at: now) && !(stopAsked.map { asked in st.since <= asked } ?? false) } ?? false
        if live, !sharing, let status { started(status) }
        if !live, sharing { stopped(status?.ended ?? "the share stopped") }
        guard live, let status else { return }
        if status.memoryWarnings > warnings {
            log.warn("broadcast extension memory warning (\(status.memoryWarnings) in this share)")
            warnings = status.memoryWarnings
        }
        guard let frame = status.frame, watching else { return }
        if picker.saw(frame, now: now), let data = folder.frame() {
            queuedBytes = (frame.seq, data)
            log.info("frame kept: changed (#\(frame.seq), \(data.count) bytes, \(frame.width)x\(frame.height))")
        }
        if !sending, let pick = picker.quietUpdate(now: now, claudeIdle: model?.claudeIdle ?? false) {
            let data = queuedBytes?.seq == pick.frame.seq ? queuedBytes?.data : folder.frame()
            queuedBytes = nil
            if let data { Task { await send(pick, data, hold: false) } }
        }
    }

    private func started(_ status: LiveStatus) {
        sharing = true
        sent = 0
        since = status.since
        warnings = status.memoryWarnings
        stopAsked = nil
        picker.reset()
        log.info("sharing started")
        Task { await model?.tellMacSharing(true) }
    }

    private func stopped(_ why: String) {
        sharing = false
        picker.reset()
        startBytes = nil
        queuedBytes = nil
        log.info("sharing stopped: \(why) (\(sent) frames sent\(since.map { ", \(Int(Date().timeIntervalSince($0))) s" } ?? ""))")
        since = nil
        Task { await model?.tellMacSharing(false) }
    }

    // MARK: The person's turn

    /// The recognizer heard the first words of a line: keep the frame on screen now.
    func speechStarted() {
        guard sharing, watching, let f = picker.speechStarted(now: .now), let data = folder?.frame() else { return }
        startBytes = (f.seq, data)
        log.info("frame kept: speech-start (#\(f.seq), \(data.count) bytes)")
    }

    /// The person's line is about to go to Claude: the frames that go with it, first.
    func turnEnding() async {
        guard sharing else { return }
        // Through Connect each frame is several relay writes: one a line is enough there.
        picker.rules.maxPerTurn = model?.state.connection.route == .cloud ? 1 : 2
        let picks = picker.turnEnded(now: .now)
        // Talking in the meeting itself: the screen is this app, which Claude needn't see.
        guard watching else { startBytes = nil; queuedBytes = nil; return }
        let start = startBytes, queued = queuedBytes
        startBytes = nil
        queuedBytes = nil
        for pick in picks {
            let data: Data? = switch pick.why {
            case .speechStart: start?.seq == pick.frame.seq ? start?.data : nil
            case .changed: queued?.seq == pick.frame.seq ? queued?.data : nil
            default: folder?.frame()
            }
            guard let data else { continue }
            await send(pick, data, hold: true)
        }
    }

    /// Claude asked to look (`screen-wanted` from the Mac, its `look_at_screen`).
    func asked(_ id: String) async {
        guard sharing else {
            // The Mac thinks a share is on: tell it it isn't, and its tool says so.
            await model?.tellMacSharing(false)
            return
        }
        guard let pick = picker.asked(), let data = folder?.frame() else { return }
        await send(pick, data, hold: false, ask: id)
    }

    private func send(_ pick: LiveFramePicker.Pick, _ data: Data, hold: Bool, ask: String? = nil) async {
        guard let model else { return }
        sending = true
        defer { sending = false }
        if let problem = await model.sendLiveFrame(data, width: pick.frame.width, height: pick.frame.height,
                                                   why: pick.why, hold: hold, ask: ask) {
            log.warn("frame not sent: \(pick.why.rawValue) (#\(pick.frame.seq)): \(problem.errorDescription ?? "")")
            return
        }
        picker.sent(pick.frame)
        sent += 1
    }

    // MARK: Stopping

    /// The meeting's Stop, or the meeting ending or pausing: the broadcast stops itself within a
    /// second or two (a file it checks, and a Darwin notification for a still screen).
    func stop(because why: String) {
        guard let folder else { return }
        stopAsked = .now
        folder.requestStop()
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(),
                                             CFNotificationName(LiveLimits.stopNotification as CFString), nil, nil, true)
        if sharing { stopped(why) }
    }
}

extension AppModel {
    /// Nobody is talking and Claude isn't answering: a quiet "screen changed" may go.
    var claudeIdle: Bool {
        guard let m = state.meeting else { return false }
        return CallTurn(meeting: m, voice: audio.voice) == .listening && !audio.voice.speaking
    }

    /// This Mac can take a live share (its hello lists `screen-live`).
    var macTakesLive: Bool? {
        launch.fixtures ? true : ScreenSend.macTakesLive(state.capabilities)
    }

    /// Whether ⋯ offers "Share your screen": a meeting on this phone, with a Mac that takes it.
    var canShareLive: Bool {
        // Fixture meetings are followed from the Mac; the menu is shown as a phone call's would be.
        (inCallOnPhone || launch.fixtures) && macTakesLive != false && liveForScreens
    }

    /// `meeting:sharing [{ on }]`: the Mac knows a share is on (for `look_at_screen`, and the
    /// host's note). Quietly: an older Mac doesn't know it, and nothing else changes.
    func tellMacSharing(_ on: Bool) async {
        guard let transport, macTakesLive == true, state.meeting?.ended == false else { return }
        let outcome = await LiveCall.send(.call(PhoneMethod.meetingSharing, [["on": .bool(on)]]), via: transport)
        if case let .answered(r) = outcome, !r.ok { PhoneLogger(.screen).info("meeting:sharing: \(r.error?.message ?? "refused")") }
    }

    /// `screen-wanted` events from the Mac: Claude asked to look at the screen.
    func liveScreenEvents(_ env: PhoneEnvelope) {
        guard let batch = env.events else { return }
        for e in batch.events where e.type == "screen-wanted" {
            guard let id = e.raw["id"]?.string else { continue }
            PhoneLogger(.screen).info("Claude asked to look at the screen")
            Task { await liveScreen.asked(id) }
        }
    }
}

// MARK: Starting: iOS's broadcast picker

/// iOS's own "Start Broadcast" sheet, with our extension chosen. The picker is a button; the
/// meeting's ⋯ presses it for the person, so starting is one tap there and one on iOS's sheet.
@MainActor
enum BroadcastPicker {
    /// The pickers made (the meeting's ⋯, the first-time sheet), weakly: the newest one on
    /// screen is pressed.
    private static let views = NSHashTable<RPSystemBroadcastPickerView>.weakObjects()
    private static var order: [ObjectIdentifier] = []

    static func make() -> RPSystemBroadcastPickerView {
        let v = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        v.preferredExtension = LiveLimits.extensionId
        v.showsMicrophoneButton = false
        views.add(v)
        order.append(ObjectIdentifier(v))
        return v
    }

    /// Shows iOS's sheet. False when there's no picker on screen to press.
    @discardableResult
    static func show() -> Bool {
        let onScreen = views.allObjects.filter { $0.window != nil }
        let newest = onScreen.max { a, b in
            (order.lastIndex(of: ObjectIdentifier(a)) ?? 0) < (order.lastIndex(of: ObjectIdentifier(b)) ?? 0)
        }
        order = order.filter { id in views.allObjects.contains { ObjectIdentifier($0) == id } }
        guard let button = newest?.subviews.compactMap({ $0 as? UIButton }).first else { return false }
        button.sendActions(for: .touchUpInside)
        return true
    }
}

/// The picker, invisible, somewhere in the meeting's view tree (iOS presents its sheet from it).
struct BroadcastPickerAnchor: UIViewRepresentable {
    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let v = BroadcastPicker.make()
        v.alpha = 0.011
        v.isUserInteractionEnabled = false
        v.accessibilityElementsHidden = true
        return v
    }

    func updateUIView(_ v: RPSystemBroadcastPickerView, context: Context) {}
}

// MARK: What it looks like

/// "Sharing your screen", over the stage while a share runs: one tap stops it.
struct LiveShareChip: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.liveScreen.sharing {
            Button {
                model.liveScreen.stop(because: "you stopped it in the meeting")
            } label: {
                HStack(spacing: 6) {
                    Circle().fill(Theme.red).frame(width: 8, height: 8)
                    Text("Sharing").font(.footnote.weight(.semibold))
                    Text("Stop").font(.footnote.weight(.semibold)).foregroundStyle(Theme.red)
                }
                .foregroundStyle(Theme.callInk)
                .padding(.horizontal, 12).padding(.vertical, 7)
                .background(.black.opacity(0.78), in: .capsule)
                .overlay(Capsule().strokeBorder(Theme.red.opacity(0.6)))
            }
            .buttonStyle(.plain)
            // Top right: the stage's own caption ("Your screen") is top left.
            .padding(.top, 10).padding(.trailing, 10)
            .accessibilityLabel("\(LiveScreen.Words.chip). \(LiveScreen.Words.stop)")
            .accessibilityHint(LiveScreen.Words.sees)
            .accessibilityIdentifier("live-share-chip")
            .transition(.opacity.combined(with: .move(edge: .top)))
        }
    }
}

/// The first time: what sharing means, then iOS's sheet. After that, ⋯ goes straight to iOS's.
struct LiveShareSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    static let seenKey = "liveShareExplained"

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 10) {
                Image(systemName: "record.circle").font(.title2).foregroundStyle(Theme.red)
                Text("Share your screen with Claude").font(.title3.weight(.semibold))
            }
            VStack(alignment: .leading, spacing: 12) {
                line("eye", LiveScreen.Words.sees)
                line("bell.badge", LiveScreen.Words.everything)
                line("lock", LiveScreen.Words.kept)
                line("stop.circle", LiveScreen.Words.ends)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("live-share-promise")
            Spacer(minLength: 0)
            Button {
                UserDefaults.standard.set(true, forKey: Self.seenKey)
                if !BroadcastPicker.show() {
                    model.dispatch(.meetingProblem("iOS's screen sharing isn't ready. Try again in a moment."))
                }
            } label: {
                Text("Start sharing").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 14)
            }
            .buttonStyle(.borderedProminent)
            .tint(Theme.callPine)
            .accessibilityIdentifier("live-share-start")
            .background(BroadcastPickerAnchor().frame(width: 1, height: 1))
            Text("iOS asks once more, then shows a red indicator while you share.")
                .font(.footnote).foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
        }
        .padding(24)
        .foregroundStyle(Theme.ink)
        // Paper, not the call's glass: the words must read clearly over the dark meeting.
        .presentationBackground(Theme.paper)
        .presentationDetents([.large])
        .onChange(of: model.liveScreen.sharing) { _, on in if on { dismiss() } }
    }

    private func line(_ symbol: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: symbol).frame(width: 22).foregroundStyle(Theme.callPine)
            Text(text).font(.callout).fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: Fixtures (INLOOP_SHOW=meeting-live)

extension AppModel {
    /// What the broadcast extension would write, from the fixture's screenshot: a share starts,
    /// you talk over the app's menu, an error alert comes up while you talk, and your line goes
    /// with both frames. The simulator can't run a broadcast; everything after the App Group's
    /// files is the real path.
    func runLiveShareFixture() async {
        guard let folder = LiveShareFolder.shared(),
              let dir = Bundle.main.url(forResource: "Fixtures", withExtension: nil),
              let menu = try? Data(contentsOf: dir.appending(path: "demo/screen.jpg")),
              let image = UIImage(data: menu), let alert = Self.withAlert(image) else { return }
        folder.clear()
        let since = Date()
        var status = LiveStatus(on: true, since: since)
        func write(_ jpeg: Data, seq: Int, moved: Date) {
            let sig = Self.signature(UIImage(data: jpeg) ?? image)
            try? folder.writeFrame(jpeg)
            status.seq = seq
            status.at = .now
            status.width = Int(image.size.width * image.scale)
            status.height = Int(image.size.height * image.scale)
            status.bytes = jpeg.count
            status.sig = Data(sig.cells).base64EncodedString()
            status.movedAt = moved
            status.alive = .now
            try? folder.writeStatus(status)
        }
        write(menu, seq: 1, moved: since.addingTimeInterval(-10))
        // The extension's heartbeat, for as long as the fixture runs.
        let beat = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                status.alive = .now
                if folder.status()?.on == true { try? folder.writeStatus(status) }
            }
        }
        defer { beat.cancel() }
        try? await Task.sleep(for: .seconds(2.5))
        liveScreen.refresh()
        liveScreen.speechStarted()
        try? await Task.sleep(for: .seconds(1.5))
        write(alert, seq: 2, moved: .now)
        liveScreen.refresh()
        try? await Task.sleep(for: .seconds(1))
        await say("I tapped save and this came up.")
        try? await Task.sleep(for: .seconds(60))
    }

    private static func withAlert(_ base: UIImage) -> Data? {
        let r = UIGraphicsImageRenderer(size: base.size, format: { let f = UIGraphicsImageRendererFormat(); f.scale = base.scale; return f }())
        let img = r.image { ctx in
            base.draw(at: .zero)
            UIColor.black.withAlphaComponent(0.45).setFill()
            ctx.fill(CGRect(origin: .zero, size: base.size))
            let w = base.size.width * 0.72, h = base.size.height * 0.16
            let box = CGRect(x: (base.size.width - w) / 2, y: (base.size.height - h) / 2, width: w, height: h)
            UIColor.systemBackground.setFill()
            UIBezierPath(roundedRect: box, cornerRadius: 14).fill()
            let title = NSAttributedString(string: "Couldn't save your order", attributes: [
                .font: UIFont.boldSystemFont(ofSize: h * 0.16), .foregroundColor: UIColor.label])
            title.draw(at: CGPoint(x: box.minX + 16, y: box.minY + h * 0.18))
            let body = NSAttributedString(string: "Error 500. Try again.", attributes: [
                .font: UIFont.systemFont(ofSize: h * 0.13), .foregroundColor: UIColor.secondaryLabel])
            body.draw(at: CGPoint(x: box.minX + 16, y: box.minY + h * 0.5))
        }
        return img.jpegData(compressionQuality: 0.6)
    }

    /// The extension's signature, made the same way from a UIImage.
    private static func signature(_ image: UIImage) -> FrameSignature {
        let w = 64, h = 128
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        bytes.withUnsafeMutableBytes { buf in
            guard let cg = image.cgImage,
                  let c = CGContext(data: buf.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return }
            c.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        return bytes.withUnsafeBufferPointer { FrameSignature.rgba($0, width: w, height: h, rowBytes: w * 4) }
    }
}
