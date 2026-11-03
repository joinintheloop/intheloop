import AVKit
import InLoopKit
import os
import SwiftUI
import UIKit

private let log = PhoneLogger(.pip)

/// The meeting in picture in picture (ADR-081): with it on, leaving the app mid-call keeps the
/// meeting going in a small window over the other app, Claude's orb and the caption in it, so
/// the person can open what they want to show Claude and send a screenshot of it.
///
/// iOS's video-call picture in picture: `AVPictureInPictureVideoCallViewController` holds what
/// the window shows, and `ContentSource(activeVideoCallSourceView:contentViewController:)` ties
/// it to a view in the call (`PiPAnchor`, the stage), whose frame iOS animates from. It needs the
/// call's audio session running (UIBackgroundModes `audio`, ADR-051), which a meeting on the
/// phone has from joining until leaving. No camera, so no multitasking-camera entitlement.
///
/// Whether leaving pauses the meeting or keeps it in the window is `CallLeave.onLeaveApp`; this
/// only arms iOS's automatic start when that answer is `.pip`.
@MainActor @Observable
final class CallPiP: NSObject, AVPictureInPictureControllerDelegate {
    /// The window is showing.
    private(set) var active = false
    /// The person asked for it from the meeting and iOS said no (or it can't here).
    private(set) var problem: String?

    @ObservationIgnored private var controller: AVPictureInPictureController?
    @ObservationIgnored private weak var source: UIView?
    @ObservationIgnored private var content: PiPContentController?
    @ObservationIgnored private var inCall = false
    @ObservationIgnored private var possibleObservation: NSKeyValueObservation?
    /// Set by `INLOOP_SHOW=meeting-pip` (screenshots): start as soon as it can.
    @ObservationIgnored var startWhenPossible = false

    /// iOS can show picture in picture on this device at all.
    var supported: Bool { AVPictureInPictureController.isPictureInPictureSupported() }

    /// It could start now: supported, set up for this call, and iOS says possible.
    var possible: Bool { supported && (controller?.isPictureInPicturePossible ?? false) }

    /// The setting under You (on unless turned off).
    var enabled: Bool { CallLeave.enabled() }

    /// What leaving the app would do now.
    var onLeave: CallLeave { CallLeave.onLeaveApp(pipEnabled: enabled, pipPossible: inCall && possible) }

    /// The stage's view in the call: the window grows out of it and goes back into it.
    func attach(_ view: UIView, model: AppModel) {
        guard supported, source !== view else { return }
        source = view
        let content = PiPContentController(model: model)
        self.content = content
        let src = AVPictureInPictureController.ContentSource(activeVideoCallSourceView: view, contentViewController: content)
        if let controller {
            controller.contentSource = src
        } else {
            let c = AVPictureInPictureController(contentSource: src)
            c.delegate = self
            controller = c
            possibleObservation = c.observe(\.isPictureInPicturePossible, options: [.new]) { [weak self] c, _ in
                let now = c.isPictureInPicturePossible
                Task { @MainActor in
                    guard let self else { return }
                    if now, self.startWhenPossible { self.startWhenPossible = false; self.start() }
                }
            }
        }
        arm()
    }

    /// The call started or ended, or the setting changed: whether iOS starts the window by itself
    /// when the person leaves the app.
    func update(inCall: Bool) {
        guard inCall != self.inCall else { arm(); return }
        self.inCall = inCall
        if !inCall {
            // The call's over: no window, and no content source left behind (as the API asks).
            controller?.stopPictureInPicture()
            controller?.contentSource = nil
            controller = nil
            possibleObservation = nil
            source = nil
            content = nil
            active = false
        }
        arm()
    }

    func settingChanged() { arm() }

    private func arm() {
        controller?.canStartPictureInPictureAutomaticallyFromInline = inCall && enabled
    }

    /// From the meeting's ⋯ menu: the small window now.
    func start() {
        problem = nil
        guard supported else { problem = "This iPhone can't show picture in picture."; return }
        guard let controller, controller.isPictureInPicturePossible else {
            problem = "Picture in picture isn't ready yet. Try again in a moment."
            return
        }
        controller.startPictureInPicture()
    }

    func stop() { controller?.stopPictureInPicture() }

    /// The person left the app mid-call: logged with what happens, for the shell log.
    func leftApp() {
        guard inCall else { return }
        log.info("left the app in a call: \(String(describing: self.onLeave))")
    }

    // MARK: AVPictureInPictureControllerDelegate

    nonisolated func pictureInPictureControllerDidStartPictureInPicture(_ c: AVPictureInPictureController) {
        Task { @MainActor in
            self.active = true
            log.info("picture in picture started")
        }
    }

    nonisolated func pictureInPictureControllerDidStopPictureInPicture(_ c: AVPictureInPictureController) {
        Task { @MainActor in
            self.active = false
            log.info("picture in picture stopped\(UIApplication.shared.applicationState != .active ? " from another app" : "")")
            // The window's close button while in another app: the person put the meeting away,
            // which is leaving it (`CallLeave.pause`), not going back to it.
            if UIApplication.shared.applicationState != .active, self.inCall { self.onClosedAway?() }
        }
    }

    /// Called when the person closes the window while away from the app. The pause of
    /// ADR-083 (`AppModel.pauseForAway`) is wired here.
    @ObservationIgnored var onClosedAway: (() -> Void)?

    nonisolated func pictureInPictureController(_ c: AVPictureInPictureController, failedToStartPictureInPictureWithError error: Error) {
        let message = error.localizedDescription
        Task { @MainActor in
            self.active = false
            self.problem = "Picture in picture didn't start: \(message)"
            log.error("pip failed: \(message)")
        }
    }

    /// The window's "back to the app" button: the meeting full screen again.
    nonisolated func pictureInPictureController(_ c: AVPictureInPictureController,
                                                restoreUserInterfaceForPictureInPictureStopWithCompletionHandler done: @escaping (Bool) -> Void) {
        // Say yes at once (iOS animates back while the meeting comes up full screen).
        done(true)
        Task { @MainActor in self.content?.model?.openLiveMeeting() }
    }
}

/// What iOS shows in the window: Claude's orb and the caption, drawn by SwiftUI from the live
/// model. iOS sizes the window from `preferredContentSize`; the view isn't touchable.
final class PiPContentController: AVPictureInPictureVideoCallViewController {
    weak var model: AppModel?

    init(model: AppModel) {
        self.model = model
        super.init(nibName: nil, bundle: nil)
        preferredContentSize = CGSize(width: 900, height: 1200)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(Theme.call)
        guard let model else { return }
        let host = UIHostingController(rootView: PiPCallView().environment(model))
        host.view.backgroundColor = .clear
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}

/// The call in the small window: the orb as it is on the call (speaking, thinking, listening),
/// the last caption, and the promise that nothing is watched.
struct PiPCallView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let m = model.state.meeting ?? LiveMeeting()
        let v = model.audio.voice
        let opening = callOpening(m, v)
        let turn: CallTurn = opening && CallTurn(meeting: m, voice: v) == .listening ? .thinking : CallTurn(meeting: m, voice: v)
        let caption = callCaptions(v).last
        GeometryReader { geo in
            let s = min(geo.size.width, geo.size.height)
            VStack(spacing: s * 0.05) {
                HStack(spacing: 6) {
                    Circle().fill(Theme.red).frame(width: 6, height: 6)
                    Text(m.title ?? "Meeting").font(.caption2.weight(.semibold)).lineLimit(1)
                }
                .foregroundStyle(Theme.callInk.opacity(0.85))
                Orb(size: s * 0.3, presence: look(turn))
                    .overlay(Circle().strokeBorder(Theme.callPine, lineWidth: 2).opacity(turn == .claude ? 1 : 0).padding(-4))
                Group {
                    if let caption {
                        Text(caption.who == .claude ? caption.text : "You: \(caption.text)")
                    } else if !m.caption.isEmpty {
                        Text(m.caption)
                    } else {
                        Text(Words.presence(m.presence, caption: "", opening: opening))
                    }
                }
                .font(.system(size: max(11, s * 0.075), weight: .medium))
                .foregroundStyle(Theme.callInk)
                .multilineTextAlignment(.center)
                .lineLimit(3)
                .minimumScaleFactor(0.7)
                Spacer(minLength: 0)
                if model.liveScreen.sharing {
                    // ADR-088: the window isn't touchable, so stopping is iOS's red indicator
                    // (or back in the meeting); the chip says sharing is on and what Claude sees.
                    VStack(spacing: s * 0.015) {
                        HStack(spacing: 5) {
                            Circle().fill(Theme.red).frame(width: max(5, s * 0.03), height: max(5, s * 0.03))
                            Text(LiveScreen.Words.chip).font(.system(size: max(10, s * 0.06), weight: .semibold))
                        }
                        .padding(.horizontal, s * 0.04).padding(.vertical, s * 0.015)
                        .background(Theme.red.opacity(0.22), in: .capsule)
                        Text(LiveScreen.Words.sees)
                            .font(.system(size: max(9, s * 0.045)))
                            .foregroundStyle(Theme.callInk2)
                            .multilineTextAlignment(.center)
                            .lineLimit(2)
                            .minimumScaleFactor(0.6)
                    }
                    .foregroundStyle(Theme.callInk)
                } else {
                    Text(ScreenWords.onlyWhenSent)
                        .font(.system(size: max(9, s * 0.05)))
                        .foregroundStyle(Theme.callInk2)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                        .minimumScaleFactor(0.6)
                }
            }
            .padding(s * 0.07)
            .frame(width: geo.size.width, height: geo.size.height)
        }
        .background(Theme.call)
        .environment(\.colorScheme, .dark)
    }

    private func look(_ turn: CallTurn) -> Orb.PresenceLook {
        switch turn {
        case .claude: .speaking
        case .thinking: .thinking
        case .you, .listening: .listening
        case .paused: .idle
        }
    }
}

/// The stage's own view, handed to picture in picture as the call's source view. Invisible; it
/// only marks where the call is on screen.
struct PiPAnchor: UIViewRepresentable {
    @Environment(AppModel.self) private var model

    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.isUserInteractionEnabled = false
        v.backgroundColor = .clear
        return v
    }

    func updateUIView(_ v: UIView, context: Context) {
        // Once it's in a window: iOS reads its frame and visibility.
        let model = model
        DispatchQueue.main.async { if v.window != nil { model.pip.attach(v, model: model) } }
    }
}
