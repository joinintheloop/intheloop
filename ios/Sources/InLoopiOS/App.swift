import InLoopKit
import SwiftUI

@main
struct InLoopApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = AppModel()
    /// "Try a demo": a fixture model shown in place of this one while it's on (Demo.swift).
    @State private var demo = DemoMode()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            // The demo's banner sits above everything, in the layout rather than over it, so it
            // pushes Today down and never covers its header (the owner, on his iPhone, Oct 31).
            VStack(spacing: 0) {
                if demo.isOn { DemoBanner() }
                Root()
            }
                .environment(demo.model ?? model)
                .environment(demo)
                .tint(Theme.pine)
                .onOpenURL { url in
                    // Pairing links come in this way; a loop link opens the loop, the call pill the meeting.
                    if url.host() == "pair" {
                        demo.exit()
                        Task { _ = await model.pair(with: url.absoluteString) }
                    } else if url.host() == "meeting" {
                        // A tap on the call pill on the Lock Screen or in the Dynamic Island (ADR-051).
                        model.openLiveMeeting()
                    } else if url.host() == "project", let name = url.pathComponents.dropFirst().first {
                        model.path = [.loop(name)]
                    }
                }
                .task {
                    if model.launch.startInDemo, !model.isPaired { demo.start() }
                    await model.start()
                    if model.launch.fixtures { await model.markReady() }
                    if model.launch.show == .tour { await model.runTour() }
                    if model.launch.show == .liveTour { await model.runLiveTour() }
                    if model.launch.show == .call { await model.meetNowForTesting() }
                }
                .onChange(of: phase) { _, now in
                    let m = demo.model ?? model
                    m.sceneActive(now == .active)
                    // Leaving the app pauses a meeting on this phone (ADR-083); a pull-down or the
                    // app switcher (inactive) doesn't.
                    if now == .background { m.sceneBackgrounded() }
                }
                // Unpair in the demo's settings leaves the demo.
                .onChange(of: demo.model?.isPaired) { _, paired in if paired == false { demo.exit() } }
        }
    }
}

struct Root: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if model.isPaired {
                // ADR-067: four tabs, the meeting a full-screen cover over any of them (RootTabs.swift).
                RootTabs()
            } else {
                PairView()
            }
        }
        .animation(.easeInOut(duration: 0.25), value: model.isPaired)
    }
}
