import InLoopKit
import os
import SwiftUI
import UIKit

private let log = PhoneLogger(.screen)

/// "Show Claude my screen" (ADR-081) in the app: one screenshot, sent into the live meeting
/// because the person chose to. Three doors lead here: the App Intent (a Shortcut after "Take
/// Screenshot", on the Action button or Back Tap), the share sheet (through the App Group), and
/// the meeting's ⋯ menu (a screenshot from Photos). Nothing is captured on its own here; a live
/// share (ADR-088, LiveScreen.swift) is its own door, started by the person with iOS's picker,
/// and its frames come through `sendLiveFrame` below.
extension AppModel {
    /// A meeting the phone is in right now, on the phone or followed from the Mac.
    var liveForScreens: Bool {
        guard let m = state.meeting else { return false }
        return !m.ended && !m.isWrappingUp
    }

    var macTakesScreens: Bool? {
        // The fixture Mac predates the hello's `screen`; it takes them (FixtureTransport).
        launch.fixtures ? true : ScreenSend.macTakesScreens(state.capabilities)
    }

    /// Sends one screenshot into the meeting: made a JPEG of at most 1600 px, sent whole over
    /// the Wi-Fi or in sealed parts through Connect, and drawn on this phone's stage at once
    /// from its own copy. Answers why it couldn't, or nil once the Mac has it.
    @discardableResult
    func sendScreen(_ data: Data, from: ScreenSource, note: String? = nil) async -> ScreenProblem? {
        if let p = ScreenSend.blocked(live: liveForScreens, reachable: online, macTakes: macTakesScreens) { return p }
        let lan = state.connection.route != .cloud
        guard let first = ScreenShot.prepare(data, maxBytes: ScreenSend.maxBytes(lan ? .lan : .relay)) else { return .notAPicture }
        rememberScreen(first)
        if let problem = await deliver(first, lan ? .lan : .relay, from: from, note: note) {
            // The Wi-Fi dropped mid-send and the session moved to Connect: smaller, in parts.
            guard lan, state.connection.route == .cloud,
                  let small = ScreenShot.prepare(data, maxBytes: ScreenSend.maxBytes(.relay)) else { return problem }
            rememberScreen(small)
            return await deliver(small, .relay, from: from, note: note)
        }
        return nil
    }

    /// One frame of a live share (ADR-088), as `LiveFramePicker` chose it: the extension's JPEG
    /// as it is when it fits the route, else made smaller. On this phone's stage at once, like a
    /// screenshot. `hold`: it goes with the line sent right after it.
    func sendLiveFrame(_ jpeg: Data, width: Int, height: Int, why: LiveWhy, hold: Bool, ask: String? = nil) async -> ScreenProblem? {
        if let p = ScreenSend.blocked(live: liveForScreens, reachable: online, macTakes: macTakesLive) { return p }
        let route: ScreenSend.Route = state.connection.route == .cloud ? .relay : .lan
        let fits = jpeg.count <= ScreenSend.maxBytes(route) && jpeg.starts(with: [0xFF, 0xD8]) && width > 0 && height > 0
        guard let shot = fits ? ScreenShot(jpeg: jpeg, width: width, height: height)
                              : ScreenShot.prepare(jpeg, maxBytes: ScreenSend.maxBytes(route)) else { return .notAPicture }
        rememberScreen(shot)
        return await deliver(shot, route, from: .live, note: nil, why: why, hold: hold, ask: ask)
    }

    private func deliver(_ shot: ScreenShot, _ route: ScreenSend.Route, from: ScreenSource, note: String?,
                         why: LiveWhy? = nil, hold: Bool? = nil, ask: String? = nil) async -> ScreenProblem? {
        guard let transport else { return .notDelivered("Not paired.") }
        for part in ScreenSend.parts(shot, route: route, from: from, note: note, why: why, hold: hold, ask: ask) {
            guard let arg = try? JSONValue.from(part) else { return .notAPicture }
            switch await LiveCall.send(.call(PhoneMethod.meetingScreen, [arg]), via: transport) {
            case let .answered(r) where r.ok: continue
            case let .answered(r): return .notDelivered(r.error?.message ?? "Your Mac couldn't take it.")
            case let .notDelivered(m): return .notDelivered(m)
            }
        }
        let reason = why.map { " (\($0.rawValue)\(hold == true ? ", with the next line" : ""))" } ?? ""
        log.info("screen \(shot.id) sent from \(from.rawValue)\(reason): \(shot.width)x\(shot.height), \(shot.jpeg.count) bytes, \(route == .lan ? "wifi" : "connect")")
        return nil
    }

    private func rememberScreen(_ shot: ScreenShot) {
        guard let image = UIImage(data: shot.jpeg) else { return }
        screens[shot.id] = image
        // A meeting shows a few at most; keep the last handful.
        if screens.count > 6, let oldest = screenOrder.first { screens[oldest] = nil; screenOrder.removeFirst() }
        screenOrder.append(shot.id)
    }

    // MARK: The share sheet's hand-off

    /// Screenshots the share sheet left in the App Group: sent now if they're still fresh,
    /// dropped if the moment has passed (a screenshot is about now).
    func pickUpScreens() async {
        guard !launch.fixtures, isPaired, let drop = ScreenDrop.shared() else { return }
        let waiting = drop.pending()
        for p in waiting.stale { drop.remove(p) }
        for p in waiting.fresh {
            guard let data = drop.image(p) else { drop.remove(p); continue }
            drop.remove(p)
            // Sent, it's on the stage; if not, the meeting says why.
            if let problem = await sendScreen(data, from: p.from, note: p.note) {
                dispatch(.meetingProblem(problem.errorDescription))
            }
        }
    }

    /// The share extension rings when it drops one: during a call the app is running, so it
    /// goes at once rather than when the app next comes to the front.
    func listenForSharedScreens() {
        let center = CFNotificationCenterGetDarwinNotifyCenter()
        let me = Unmanaged.passUnretained(self).toOpaque()
        CFNotificationCenterAddObserver(center, me, { _, observer, _, _, _ in
            guard let observer else { return }
            let model = Unmanaged<AppModel>.fromOpaque(observer).takeUnretainedValue()
            Task { @MainActor in await model.pickUpScreens() }
        }, ScreenDrop.notification as CFString, nil, .deliverImmediately)
    }

    /// Tells the share extension whether a meeting is on (so it offers "Show Claude"), and
    /// picture in picture whether there's a call to keep in its window.
    /// The mark also says whether a live share may run (ADR-088): paused or over, the broadcast
    /// stops itself, and the app asks it to at once.
    func syncScreenShare() {
        pip.update(inCall: inCallOnPhone)
        liveScreen.follow(inCall: inCallOnPhone)
        let paused = audio.voice.paused == .away
        if paused, liveScreen.sharing { liveScreen.stop(because: "the meeting paused") }
        guard !launch.fixtures else { return }
        let next: LiveMeetingMark? = liveForScreens && joined
            ? LiveMeetingMark(project: state.meeting?.project ?? "", title: state.meeting?.title,
                              since: meetingMark?.since ?? .now, takesScreens: macTakesScreens,
                              paused: paused, takesLive: macTakesLive)
            : nil
        guard next?.project != meetingMark?.project || next?.takesScreens != meetingMark?.takesScreens
            || next?.paused != meetingMark?.paused || next?.takesLive != meetingMark?.takesLive
            || (next == nil) != (meetingMark == nil) else { return }
        meetingMark = next
        if let next { next.save() } else { LiveMeetingMark.remove() }
    }

    /// The picture for a screenshot on stage, if this phone sent it.
    func screen(_ id: String) -> UIImage? { screens[id] }

    /// A tap on your own screenshot on stage: the ring at once, and the spot in words for your
    /// next line. No call to the Mac; the picture is this phone's.
    func pointAtScreen(_ id: String, x: Double, y: Double, size: CGSize) {
        var tap = Pointing(key: "screen:\(id)", part: "screen", x: x, y: y)
        tap.anchor = screenPointWords(x: x, y: y, width: size.width, height: size.height)
        tap.text = "Your screen"
        let side = min(size.width, size.height) * 0.12
        tap.box = Box(x: x - side / 2, y: y - side / 2, w: side, h: side)
        pointing = tap
    }
}

/// Words the screen-sharing pieces share, so the promise reads the same everywhere.
enum ScreenWords {
    static let onlyWhenSent = "Claude sees your screen only when you send a screenshot or share it."
    static let title = "Show Claude your screen"
}

/// The intent's way to the app's model: the app process runs App Intents, and during a call
/// it's already running (the call's audio keeps it alive), so the intent finds the model here.
@MainActor
enum ScreenRelay {
    static weak var model: AppModel?
}
