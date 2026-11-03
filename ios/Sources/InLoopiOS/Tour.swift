import InLoopKit
import SwiftUI

/// The recorded demo (`INLOOP_SHOW=tour` with fixtures): Today → a loop → feedback sent →
/// Meet now → the call: the real page on stage with Claude's mark, you talking (open mic, then
/// pointing at the hours and holding the mic to talk), the before and after, the call turned
/// sideways, minimized to Today and back → a decision → the After card. Driven through the same
/// calls the controls make, at a pace a person could follow. Speech is simulated: the simulator
/// has no microphone to listen to.
extension AppModel {
    func runTour() async {
        func wait(_ s: Double) async { try? await Task.sleep(for: .seconds(s)) }
        func until(_ timeout: Double, _ check: () -> Bool) async {
            let end = Date().addingTimeInterval(timeout)
            while !check(), Date() < end { await wait(0.1) }
        }
        await until(5) { online && state.home != nil }
        // ios-shots.sh starts recording once the app is ready, then says go (a file in Caches),
        // so the video opens on Today however slow the launch was. Without it, start anyway.
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        await until(30) { FileManager.default.fileExists(atPath: caches.appending(path: "inloop-go").path) }
        defer { try? Data("done".utf8).write(to: caches.appending(path: "inloop-tour-done")) }
        await wait(3)

        // A loop, and a note for Claude.
        path.append(.loop("crumb"))
        await wait(2)
        let note = "Make the preorder button green."
        for ch in note {
            drafts["crumb", default: ""].append(ch)
            await wait(0.04)
        }
        await wait(0.5)
        pressed = "send"
        await wait(0.3)
        pressed = nil
        await sendNote(note, to: "crumb")
        await wait(2)

        // Meet now: the phone takes the meeting. The page is on stage, Claude's loop on the name.
        guard let loop = state.loop("crumb") else { return }
        await startMeeting(loop)
        let started = Date()
        func at(_ s: Double) async { await wait(max(0, s - Date().timeIntervalSince(started))) }

        // Unmute and answer out loud.
        await at(6)
        await audio.simulate("Yes, much better. Can the preorder button be green?")

        // The before and after: a look at the before, then sideways like a call.
        await until(10) { state.meeting?.stagePicture?.parts.count == 2 }
        await wait(1.2)
        withAnimation { stageSide = "before" }
        await wait(1.8)
        withAnimation { stageSide = "after" }
        await wait(1)
        Orientation.turn(landscape: true)
        await wait(4)
        Orientation.turn(landscape: false)

        // The hours: point at Saturday, hold the mic, say what to change.
        await until(10) { state.meeting?.stage?.headline == "Your hours, on a phone" && state.meeting?.stagePicture != nil }
        await wait(2.5)
        if let key = state.meeting?.stagePicture?.key {
            await point(key: key, part: "page", x: 120, y: 482)
        }
        await wait(1.6)
        if audio.voice.mic == .open { audio.send(.micTapped) }
        await wait(0.6)
        await audio.simulate("Can Saturday say eight to one?", holding: true)
        await wait(2)

        // Minimized: the call floats over Today; a tap goes back in.
        meetingOpen = false
        await wait(3.5)
        pressed = "pill"
        await wait(0.3)
        pressed = nil
        openLiveMeeting()

        // The decision, as a sheet with big buttons.
        await until(40) { state.meeting?.ask != nil }
        await wait(3)
        if let ask = state.meeting?.ask {
            pressed = "option-B"
            await wait(0.6)
            await answer(ask, .choice(id: ask.id, optionId: "B"))
            pressed = nil
        }

        // The wrap-up asks for a rating; the After card shows what's next.
        await until(30) { state.meeting?.isWrappingUp == true }
        await wait(2.5)
        pressed = "rate-5"
        await wait(0.5)
        await rate(5)
        pressed = nil
        await wait(6)
    }
}

extension AppModel {
    /// The demo against a real Mac's bridge (`inloop phone --pair --demo-home`): Meet now, the
    /// Mac's own pictures of the stage, a tap on the preorder button and a held mic, the
    /// decision, Leave. Speech is simulated; everything else goes over the LAN.
    func runLiveTour() async {
        func wait(_ s: Double) async { try? await Task.sleep(for: .seconds(s)) }
        func until(_ timeout: Double, _ check: () -> Bool) async {
            let end = Date().addingTimeInterval(timeout)
            while !check(), Date() < end { await wait(0.1) }
        }
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        await until(60) { online && state.home != nil }
        try? Data("ready".utf8).write(to: caches.appending(path: "inloop-ready"))
        await until(60) { FileManager.default.fileExists(atPath: caches.appending(path: "inloop-go").path) }
        defer { try? Data("done".utf8).write(to: caches.appending(path: "inloop-tour-done")) }
        await wait(2.5)
        guard let loop = state.loop("crumb") else { return }
        await startMeeting(loop)
        // The preorder button on stage: point at it and say what to change, holding the mic.
        await until(30) { state.meeting?.stagePicture?.parts.first?.target.map { $0.y > 200 } == true }
        await wait(1.5)
        if let p = state.meeting?.stagePicture, let t = p.parts.first?.target {
            await point(key: p.key, part: "page", x: t.midX, y: t.midY)
        }
        await wait(1.2)
        await audio.simulate("Can it say Order for Saturday instead?", holding: true)
        await until(30) { state.meeting?.ask != nil }
        await wait(2.5)
        if let ask = state.meeting?.ask {
            await answer(ask, .choice(id: ask.id, optionId: "B"))
        }
        await wait(4)
        pressed = "leave"
        await leave()
        pressed = nil
        await wait(6)
    }
}
