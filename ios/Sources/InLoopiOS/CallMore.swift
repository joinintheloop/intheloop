import InLoopKit
import PhotosUI
import SwiftUI

/// The call bar's ⋯ (ADR-081, docs/brain/ui-principles.md: one bar, extras in ⋯): show Claude a
/// screenshot from Photos, share the screen live while testing an app (ADR-088), the meeting in
/// picture in picture, and how to set up one press.
struct CallMoreButton: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting
    @State private var picking = false
    @State private var picked: PhotosPickerItem?
    @State private var setup = false
    @State private var explainLive = false

    var body: some View {
        Menu {
            Button { picking = true } label: {
                Label("Show Claude a screenshot", systemImage: "photo.on.rectangle")
            }
            .accessibilityIdentifier("call-more-screenshot")
            if model.liveScreen.sharing {
                Button(role: .destructive) { model.liveScreen.stop(because: "you stopped it in the meeting") } label: {
                    Label(LiveScreen.Words.stop, systemImage: "stop.circle")
                }
                .accessibilityIdentifier("call-more-stop-sharing")
            } else if model.canShareLive {
                Button(action: shareLive) {
                    Label(LiveScreen.Words.start, systemImage: "record.circle")
                }
                .accessibilityIdentifier("call-more-share-live")
            }
            if meeting.fromPhone, model.pip.supported {
                Button { model.pip.start() } label: {
                    Label("Picture in picture", systemImage: "pip.enter")
                }
                .accessibilityIdentifier("call-more-pip")
            }
            Button { setup = true } label: {
                Label("Set up one press", systemImage: "iphone.gen3")
            }
            .accessibilityIdentifier("call-more-setup")
            Section(model.liveScreen.sharing ? LiveScreen.Words.sees : ScreenWords.onlyWhenSent) {}
        } label: {
            BarLabel(symbol: "ellipsis", label: "More", on: picking || setup || explainLive)
        }
        .frame(maxWidth: .infinity)
        .accessibilityLabel("More")
        .accessibilityIdentifier("call-more")
        // iOS's broadcast picker, invisible, for "Share your screen" to press.
        .background(BroadcastPickerAnchor().frame(width: 1, height: 1))
        .photosPicker(isPresented: $picking, selection: $picked, matching: .screenshots)
        .onChange(of: picked) { _, item in
            guard let item else { return }
            picked = nil
            Task {
                guard let data = try? await item.loadTransferable(type: Data.self) else {
                    model.dispatch(.meetingProblem(ScreenProblem.notAPicture.errorDescription))
                    return
                }
                if let problem = await model.sendScreen(data, from: .meeting) {
                    model.dispatch(.meetingProblem(problem.errorDescription))
                }
            }
        }
        .sheet(isPresented: $setup) {
            NavigationStack { ScreenSetupView(inMeeting: true) { setup = false } }
                .environment(\.colorScheme, .light)
        }
        .sheet(isPresented: $explainLive) {
            LiveShareSheet().environment(\.colorScheme, .light)
        }
        .onChange(of: model.pip.problem) { _, p in if let p { model.dispatch(.meetingProblem(p)) } }
    }

    /// The first time, what sharing means and then iOS's sheet; after that, iOS's sheet at once.
    private func shareLive() {
        if !UserDefaults.standard.bool(forKey: LiveShareSheet.seenKey) || model.launch.fixtures {
            explainLive = true
        } else if !BroadcastPicker.show() {
            explainLive = true
        }
    }
}
