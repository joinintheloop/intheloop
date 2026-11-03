import InLoopKit
import SwiftUI

/// New loop (ADR-067, the Mac's Oct 31 design): a full-screen sheet on the pine field. First what
/// it's about and what it starts from (a template, From scratch, or someone's starting point),
/// then how Claude works with you (the role, how far it goes before checking in, and what you
/// decide), then Create. Making a loop is live: with the Mac asleep the sheet still lets you set
/// it up, and offers to wait for the Mac rather than queue it.
struct NewLoopSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var flow = NewLoopFlow()
    @State private var showReview = false
    @State private var forward = true
    /// The start page is scrolled past its pine hero: the bar turns to paper.
    @State private var onPaper = false
    /// Made: the sheet offers the first meeting before it goes.
    @State private var made: LoopSummary?
    /// The loop it made, and whether to start its first meeting now.
    let onCreated: (LoopSummary, NewLoopNext) -> Void

    private var catalog: CatalogSnapshot? { model.state.catalog?.value }
    /// An older Mac can't make loops for the phone; one that hasn't answered yet might.
    private var macTooOld: Bool {
        guard model.state.home != nil else { return false }
        return !(model.state.capabilities?.contains("new-loop") ?? false)
    }

    var body: some View {
        ZStack {
            background.ignoresSafeArea()
            if let made {
                NewLoopMadePage(loop: made) { next in
                    dismiss()
                    onCreated(made, next)
                }
                .transition(.opacity)
            } else {
                page
                    .id(flow.page)
                    .transition(reduceMotion ? .opacity : .asymmetric(
                        insertion: .move(edge: forward ? .trailing : .leading).combined(with: .opacity),
                        removal: .move(edge: forward ? .leading : .trailing).combined(with: .opacity)))
            }
        }
        // The bars stop growing at the largest standard size (as the system's own do), so the
        // page between them keeps room to read.
        .safeAreaInset(edge: .top, spacing: 0) { if made == nil { topBar.dynamicTypeSize(...DynamicTypeSize.xxxLarge) } }
        .safeAreaInset(edge: .bottom, spacing: 0) { if made == nil { actionBar.dynamicTypeSize(...DynamicTypeSize.accessibility1) } }
        .overlay { if made == nil, flow.creating || flow.waiting { MakingIt(flow: flow) } }
        .sheet(isPresented: $showReview) {
            StartingPointSheet(flow: flow, onUse: {
                showReview = false
                go(.role)
            }, onCancel: {
                showReview = false
                Task { await flow.cancelReview(model: model) }
            })
            .interactiveDismissDisabled(flow.reviewing)
        }
        .task(id: model.online) { if model.online { await model.refresh(.catalog) } }
        .task {
            // A screenshot run's page waits for the fixtures' Mac to answer first.
            if NewLoopLaunch.current.open == .newLoop, model.launch.fixtures, !model.launch.macAsleep {
                for _ in 0..<40 where model.state.catalog == nil { try? await Task.sleep(for: .milliseconds(250)) }
            }
            await applyLaunch()
        }
        // Waiting for a sleeping Mac: the moment it answers, the loop is made.
        .onChange(of: model.online) { _, online in
            if online, flow.waiting { flow.waiting = false; Task { await create() } }
        }
    }

    /// The field behind every page; the start page's paper panel runs on past its end.
    private var background: some View { PineField() }

    @ViewBuilder private var page: some View {
        switch flow.page {
        case .start:
            NewLoopStart(flow: flow, macTooOld: macTooOld, scrolledToPaper: $onPaper) { from in
                showReview = true
                Task { await flow.startReview(from, model: model) }
            }
        case .role: NewLoopRolePage(flow: flow)
        case .step: NewLoopStepPage(flow: flow)
        case .involve: NewLoopInvolvePage(flow: flow)
        }
    }

    // MARK: Top and bottom

    private var topBar: some View {
        HStack(spacing: 12) {
            Button {
                if flow.page == .start { dismiss() } else { back() }
            } label: {
                Image(systemName: flow.page == .start ? "xmark" : "chevron.left")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(barOnPaper ? Theme.ink : .white)
                    .frame(width: 44, height: 44)
                    .background(barOnPaper ? Theme.line.opacity(0.7) : .white.opacity(0.14), in: .circle)
            }
            .accessibilityLabel(flow.page == .start ? "Close" : "Back")
            .accessibilityIdentifier("new-loop-close")
            Spacer(minLength: 0)
            Steps(at: flow.page, skipped: flow.roleSkipped, onPaper: barOnPaper)
            Spacer(minLength: 0)
            Color.clear.frame(width: 44, height: 44)
        }
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 6)
        .background {
            if barOnPaper {
                Rectangle().fill(.bar).ignoresSafeArea()
                    .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
                    .transition(.opacity)
            } else if flow.page != .start {
                // The field's own top colour, fading out below, so a page scrolled up passes under
                // Back and the dots instead of showing through them.
                LinearGradient(stops: [.init(color: .rgb(0x2f6c5f), location: 0),
                                       .init(color: .rgb(0x2f6c5f), location: 0.78),
                                       .init(color: .rgb(0x2f6c5f).opacity(0), location: 1)],
                               startPoint: .top, endPoint: .bottom)
                    .padding(.bottom, -14)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: barOnPaper)
    }

    private var barOnPaper: Bool { flow.page == .start && onPaper }

    @ViewBuilder private var actionBar: some View {
        let onPaper = flow.page == .start
        VStack(spacing: 8) {
            if let e = flow.error {
                Label(e, systemImage: "exclamationmark.circle")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(onPaper ? Theme.red : .white)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("new-loop-error")
            }
            switch flow.page {
            case .start:
                Button { go(.role) } label: { Text("Next: how Claude works") }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(!flow.canStart(catalog) || macTooOld)
                    .accessibilityIdentifier("new-loop-next")
            case .role:
                Button { go(.step) } label: { Text("Next") }
                    .buttonStyle(PineFieldButtonStyle())
                    .disabled(flow.role == nil)
                Button { flow.skipRole(); go(.involve) } label: {
                    Text("Decide in the first meeting").font(.subheadline.weight(.semibold)).foregroundStyle(.white.opacity(0.85))
                        .frame(maxWidth: .infinity, minHeight: 36)
                }
            case .step:
                Button { go(.involve) } label: { Text("Next") }
                    .buttonStyle(PineFieldButtonStyle())
                    .disabled(flow.step == nil)
            case .involve:
                Button { Task { await createOrWait() } } label: {
                    Label(model.online ? "Create loop" : "Create when my Mac wakes",
                          systemImage: model.online ? "checkmark" : "moon.zzz")
                }
                .buttonStyle(PineFieldButtonStyle())
                .disabled(flow.title(catalog).isEmpty || flow.creating)
                .accessibilityIdentifier("new-loop-create")
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 12)
        .padding(.bottom, 8)
        .background {
            if onPaper {
                Theme.paper.opacity(0.96).ignoresSafeArea()
                    .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
            } else {
                // The cards slide under a firm field, so the buttons never sit on a card's words.
                LinearGradient(stops: [.init(color: .rgb(0x1d4a40).opacity(0), location: 0),
                                       .init(color: .rgb(0x1d4a40).opacity(0.97), location: 0.3),
                                       .init(color: .rgb(0x1d4a40), location: 1)],
                               startPoint: .top, endPoint: .bottom)
                    .padding(.top, -24)
                    .ignoresSafeArea()
            }
        }
    }

    // MARK: Moving between pages

    private func go(_ p: NewLoopFlow.Page) {
        flow.error = nil
        if p == .role, flow.role == nil, !flow.roleSkipped, let s = flow.suggestedRole(catalog) {
            flow.pick(role: s, in: catalog?.choices)
        }
        if p == .role { flow.roleSkipped = false }
        forward = p > flow.page
        withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(response: 0.42, dampingFraction: 0.9)) { flow.page = p }
    }

    private func back() {
        let to: NewLoopFlow.Page = switch flow.page {
        case .start, .role: .start
        case .step: .role
        case .involve: flow.roleSkipped ? .role : .step
        }
        go(to)
    }

    private func createOrWait() async {
        guard model.online else {
            // Not queued: a loop must never appear on the Mac long after the phone gave up on it.
            withAnimation { flow.waiting = true }
            return
        }
        await create()
    }

    private func create() async {
        guard let loop = await flow.create(model: model) else { return }
        // The first meeting is offered before the sheet goes (ADR-072).
        withAnimation(.easeInOut(duration: 0.25)) { made = loop }
    }

    /// A screenshot run's page (fixtures only).
    private func applyLaunch() async {
        let l = NewLoopLaunch.current
        guard l.open == .newLoop else { return }
        if let t = l.text { flow.description = t }
        if l.review {
            showReview = true
            await flow.startReview(["featured": "grocery-list"], model: model)
            return
        }
        if l.page > .start {
            if flow.description.isEmpty { flow.description = "Mia’s 40th birthday in March: a garden party for about 40 people, on a budget." }
            flow.starter = "event"
            go(.role)
            if l.page >= .step { flow.page = .step }
            if l.page == .involve { flow.page = .involve }
            if l.autoCreate {
                try? await Task.sleep(for: .seconds(1.5))
                await createOrWait()
                if l.meetNow, let made {
                    try? await Task.sleep(for: .seconds(1.5))
                    dismiss()
                    onCreated(made, .meetNow)
                }
            }
        }
    }
}

/// The four steps as dots at the top: where you are, and what's done.
private struct Steps: View {
    let at: NewLoopFlow.Page
    let skipped: Bool
    var onPaper = false

    var body: some View {
        HStack(spacing: 6) {
            ForEach(NewLoopFlow.Page.allCases, id: \.rawValue) { p in
                Capsule()
                    .fill(onPaper ? (p <= at ? Theme.pine : Theme.line) : (p <= at ? Color.white : Color.white.opacity(0.28)))
                    .frame(width: p == at ? 22 : 8, height: 8)
                    .opacity(skipped && (p == .step) ? 0.4 : 1)
            }
        }
        .animation(.spring(response: 0.4, dampingFraction: 0.8), value: at)
        .accessibilityElement()
        .accessibilityLabel("Step \(at.rawValue + 1) of \(NewLoopFlow.Page.allCases.count)")
    }
}

/// Making the loop, or waiting for the Mac to wake to make it.
private struct MakingIt: View {
    @Environment(AppModel.self) private var model
    @Bindable var flow: NewLoopFlow

    var body: some View {
        ZStack {
            PineField().ignoresSafeArea()
            VStack(spacing: 18) {
                OpenOMark(size: 64, look: .working, arc: .rgb(0xe6f2ed), dot: .rgb(0xe8b03a))
                Text(flow.waiting ? "Waiting for \(model.macName)" : "Making your loop")
                    .font(Theme.heading(.title)).foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                Text(flow.waiting
                     ? "New loops are made on your Mac. \(model.reach.map { "\($0.headline)." } ?? "It needs to be awake.") Your loop is made the moment it answers. Keep this screen open."
                     : "On \(model.macName). A starting point takes a little longer.")
                    .font(.subheadline).foregroundStyle(.white.opacity(0.82))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                if flow.waiting, model.reach != nil {
                    // ADR-074: what fixes it, from here too.
                    ReachButton(identifier: "new-loop-reach") {
                        Label("What to check", systemImage: "questionmark.circle")
                            .font(.body.weight(.semibold)).foregroundStyle(.white)
                            .padding(.horizontal, 18).frame(minHeight: 44)
                            .background(.white.opacity(0.14), in: .capsule)
                    }
                }
                if flow.waiting {
                    Button("Stop waiting") { withAnimation { flow.waiting = false } }
                        .font(.body.weight(.semibold)).foregroundStyle(.white)
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("new-loop-stop-waiting")
                }
            }
            .padding(32)
        }
        .transition(.opacity)
        .accessibilityElement(children: .contain)
    }
}

// MARK: - Page 1: what it's about, and what it starts from

struct NewLoopStart: View {
    @Environment(AppModel.self) private var model
    @Environment(\.colorScheme) private var scheme
    @Bindable var flow: NewLoopFlow
    let macTooOld: Bool
    @Binding var scrolledToPaper: Bool
    let review: (JSONValue) -> Void
    @FocusState private var writing: Bool

    private var catalog: CatalogSnapshot? { model.state.catalog?.value }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                hero
                paper
            }
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > heroHeight - 8 } action: { _, now in
            scrolledToPaper = now
        }
    }

    @State private var heroHeight: CGFloat = 360

    private var hero: some View {
        VStack(alignment: .leading, spacing: 14) {
            FieldEyebrow(text: "New loop")
            Text("What do you want to work on?")
                .font(Theme.heading(.title)).foregroundStyle(.white)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            ZStack(alignment: .topLeading) {
                if flow.description.isEmpty {
                    // A hint, not an answer (the owner, 2026-11-01: "make this box more clear it
                    // is placeholder"): lighter, smaller, italic, and led by "For example".
                    (Text("For example: ").fontWeight(.semibold) + Text("a website for my bakery, Mia’s 40th birthday, learning sourdough. A sentence is plenty."))
                        .font(.callout).italic()
                        .foregroundStyle(Theme.ink3.opacity(scheme == .dark ? 0.75 : 0.7))
                        .padding(.horizontal, 5).padding(.vertical, 8)
                        .padding(.trailing, 44)
                        .accessibilityHidden(true)
                }
                TextEditor(text: $flow.description)
                    .font(.body).foregroundStyle(Theme.ink)
                    .scrollContentBackground(.hidden)
                    .focused($writing)
                    .frame(minHeight: 92)
                    .padding(.trailing, 44)
                    .accessibilityLabel("What do you want to work on?")
                    .accessibilityHint("For example, a website for my bakery, or learning sourdough.")
                    .accessibilityIdentifier("new-loop-about")
                    .disabled(model.audio.dictating)
                DictateButton(text: $flow.description, before: { writing = false })
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
            }
            .padding(10)
            .background(scheme == .dark ? Theme.card : .rgb(0xfffdf9), in: .rect(cornerRadius: 16, style: .continuous))
            .shadow(color: .black.opacity(0.18), radius: 14, y: 8)
            if LoopNaming.looksLikeRepo(flow.description) {
                HStack(spacing: 10) {
                    LoopGlyph(kind: .template, id: "starting-point", size: 28, ink: .onField)
                    Text("That’s a GitHub link. Use it as a starting point?")
                        .font(.footnote.weight(.medium)).foregroundStyle(.white)
                    Spacer(minLength: 0)
                    Button("Review it") {
                        writing = false
                        review(["link": .string(LoopNaming.repoLink(flow.description))])
                    }
                    .font(.footnote.weight(.semibold))
                    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).tint(Theme.amber)
                }
                .padding(10)
                .background(.white.opacity(0.1), in: .rect(cornerRadius: 14, style: .continuous))
            }
            if macTooOld {
                FieldNote(symbol: "arrow.down.circle", text: "\(model.macName) needs an update to start loops from your iPhone. Update In the Loop on your Mac, then try again.")
            } else if !model.online {
                // ADR-074: why, and a way into what fixes it.
                ReachButton(identifier: "new-loop-reach") {
                    FieldNote(symbol: model.reach?.symbol ?? "moon.zzz",
                              text: "\(model.reach?.headline ?? "\(model.macName) isn\u{2019}t answering"). Set your loop up now: making it waits until your Mac answers.",
                              more: model.reach != nil)
                }
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .padding(.bottom, 26)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { heroHeight = $0 }
    }

    private var paper: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let r = flow.review {
                PaperLabel(text: "Starting from")
                ChosenStartingPoint(review: r) { Task { await flow.cancelReview(model: model) } }
            } else {
                PaperLabel(text: "Start from")
                ScratchCard(on: flow.starter == nil) { pick(nil) }
                if let starters = catalog?.starters.filter({ !$0.isFromScratch }) {
                    ForEach(Array(starters.enumerated()), id: \.element.id) { i, s in
                        TemplateCard(starter: s, on: flow.starter == s.id, index: i) { pick(flow.starter == s.id ? nil : s.id) }
                    }
                } else {
                    CatalogMissing()
                }
                StartingPoints(flow: flow, review: review)
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 22)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(alignment: .top) {
            // Runs on below the end, so pulling past the last card shows paper, not the field.
            UnevenRoundedRectangle(topLeadingRadius: 28, topTrailingRadius: 28, style: .continuous)
                .fill(Theme.paper).padding(.bottom, -1200)
        }
    }

    private func pick(_ id: String?) {
        writing = false
        withAnimation(.spring(response: 0.35, dampingFraction: 0.8)) {
            flow.starter = id
            // A template brings its own role; From scratch leaves it to the role page.
            flow.role = nil
        }
    }
}

/// From scratch: the first card, on the pine field.
private struct ScratchCard: View {
    let on: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 16) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("From scratch").font(Theme.heading(.title2)).foregroundStyle(.white)
                    Text("Anything at all. You set it up together in your first meeting.")
                        .font(.subheadline).foregroundStyle(.white.opacity(0.85))
                        .fixedSize(horizontal: false, vertical: true)
                    After(text: "After it: a charter, and Claude working the way you chose", onField: true)
                }
                Spacer(minLength: 0)
                LoopGlyph(kind: .template, id: "open", size: 58, ink: .onField)
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .pineField(radius: 20)
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(on ? Color.rgb(0xe6f2ed) : .clear, lineWidth: 2.5))
            .contentShape(.rect)
        }
        .buttonStyle(PressableStyle())
        .accessibilityAddTraits(on ? [.isSelected] : [])
        .accessibilityIdentifier("starter-open")
    }
}

/// A template: its picture, its name, what it promises and what you'll have after the first meeting.
private struct TemplateCard: View {
    let starter: PhoneStarter
    let on: Bool
    let index: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 14) {
                LoopGlyphTile(kind: .template, id: starter.source == "personal" ? "page" : starter.id, tone: TemplateTone.of(starter.id))
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 4) {
                        Text(starter.label).font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                        if starter.source == "personal" { Text("· yours").font(.subheadline).foregroundStyle(Theme.ink3) }
                    }
                    Text(starter.promise ?? starter.blurb).font(.subheadline).foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    if let after = starter.after ?? starter.deliverable {
                        After(text: "After it: \(LoopWords.lower(after))")
                    }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: .rect(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(on ? Theme.pine : Theme.line, lineWidth: on ? 2 : 1))
            .overlay(alignment: .topTrailing) { if on { Picked() } }
            .shadow(color: .black.opacity(on ? 0.1 : 0.04), radius: on ? 14 : 8, y: on ? 8 : 4)
            .contentShape(.rect)
        }
        .buttonStyle(PressableStyle())
        .accessibilityAddTraits(on ? [.isSelected] : [])
        .accessibilityIdentifier("starter-\(starter.id)")
    }
}

/// Featured starting points, and a pasted GitHub link (ADR-065).
private struct StartingPoints: View {
    @Environment(AppModel.self) private var model
    @Bindable var flow: NewLoopFlow
    let review: (JSONValue) -> Void
    @FocusState private var linkFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                PaperLabel(text: "Starting points")
                Text("Someone’s loop to start from. Your Mac checks it, and takes out anything that could run, before anything is copied.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.top, 14)
            ForEach(model.state.catalog?.value.featured ?? []) { f in
                Button { review(["featured": .string(f.id)]) } label: {
                    HStack(alignment: .top, spacing: 14) {
                        LoopGlyphTile(kind: .template, id: "starting-point", tone: .kraft)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(f.name).font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                            Text(f.promise).font(.subheadline).foregroundStyle(Theme.ink2)
                                .fixedSize(horizontal: false, vertical: true)
                            if let after = f.after { After(text: "After it: \(LoopWords.lower(after))") }
                            Label("Reviewed by \(f.reviewed.by)", systemImage: "checkmark.seal")
                                .font(.caption.weight(.medium)).foregroundStyle(Theme.pine)
                                .padding(.top, 2)
                        }
                        .multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3)
                            .padding(.top, 4)
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.card, in: .rect(cornerRadius: 18, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
                    .contentShape(.rect)
                }
                .buttonStyle(PressableStyle())
                .disabled(!model.online)
                .accessibilityHint("Your Mac checks it, then shows what you’d start with")
                .accessibilityIdentifier("featured-\(f.id)")
            }
            VStack(alignment: .leading, spacing: 10) {
                Label("Paste a GitHub link", systemImage: "link").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                HStack(spacing: 8) {
                    TextField("github.com/someone/their-loop", text: $flow.link)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .keyboardType(.URL).submitLabel(.go)
                        .focused($linkFocused)
                        .padding(.horizontal, 12).frame(minHeight: 44)
                        .background(Theme.paper, in: .rect(cornerRadius: 12, style: .continuous))
                        .onSubmit(go)
                        .accessibilityIdentifier("starting-link")
                    Button("Review", action: go)
                        .font(.subheadline.weight(.semibold))
                        .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).tint(Theme.pine)
                        .disabled(!LoopNaming.looksLikeRepo(flow.link) || !model.online)
                }
                if !model.online {
                    Text("Your Mac checks a starting point, so this waits until it’s awake.")
                        .font(.footnote).foregroundStyle(Theme.ink3)
                }
            }
            .padding(14)
            .background(Theme.card, in: .rect(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(Theme.line, style: StrokeStyle(lineWidth: 1, dash: [5, 4])))
        }
    }

    private func go() {
        guard LoopNaming.looksLikeRepo(flow.link) else { return }
        linkFocused = false
        review(["link": .string(LoopNaming.repoLink(flow.link))])
    }
}

/// The starting point that was reviewed and taken: what the loop starts from, and a way out.
private struct ChosenStartingPoint: View {
    let review: PhoneStartingReview
    let drop: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            LoopGlyphTile(kind: .template, id: "starting-point", tone: .kraft)
            VStack(alignment: .leading, spacing: 4) {
                Text(review.name).font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                Text("\(review.source.owner)/\(review.source.repo)").font(.footnote.monospaced()).foregroundStyle(Theme.ink3)
                Text(review.promise).font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                Button("Don’t use it", role: .destructive, action: drop).font(.subheadline.weight(.semibold)).padding(.top, 4)
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(Theme.card, in: .rect(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Theme.pine, lineWidth: 2))
    }
}

/// No catalog yet (the Mac hasn't sent one): From scratch still works.
private struct CatalogMissing: View {
    var body: some View {
        Text("The templates come from your Mac. They show here once it’s answered; From scratch works without them.")
            .font(.footnote).foregroundStyle(Theme.ink3)
            .padding(.vertical, 6)
    }
}

// MARK: - Shared pieces of the flow

/// The pine colour field the sheets open on (loop-flow.css's `--lf-field`), with the Open O drawn
/// big and faint as its one piece of structure.
struct PineField: View {
    var ring = true

    var body: some View {
        ZStack {
            RadialGradient(colors: [.rgb(0x3a7c6d), .rgb(0x2a6559), .rgb(0x1d4a40)],
                           center: .topLeading, startRadius: 0, endRadius: 700)
            if ring {
                GeometryReader { geo in
                    let d = min(geo.size.width * 1.05, 520)
                    OpenOMark(size: d, arc: .white.opacity(0.06), dot: .rgb(0xe8b03a).opacity(0.22))
                        .position(x: geo.size.width - d * 0.18, y: d * 0.32)
                }
                .allowsHitTesting(false)
            }
        }
        .clipped()
        .accessibilityHidden(true)
    }
}

extension View {
    /// On the pine field, in a rounded card.
    func pineField(radius: CGFloat) -> some View {
        background { PineField() }
            .clipShape(.rect(cornerRadius: radius, style: .continuous))
    }
}

/// The main button on the pine field: paper, with pine words (the Mac's "Join early").
struct PineFieldButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    @Environment(\.colorScheme) private var scheme

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(enabled ? Color.rgb(0x1d4a40) : .white.opacity(0.55))
            .frame(maxWidth: .infinity, minHeight: 50)
            .padding(.horizontal, 16)
            .background(enabled ? Color.rgb(0xfffdf9).opacity(configuration.isPressed ? 0.85 : 1) : .white.opacity(0.14),
                        in: .rect(cornerRadius: 14, style: .continuous))
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// The small capitals over a sheet's title, with the Open O.
struct FieldEyebrow: View {
    let text: String

    var body: some View {
        HStack(spacing: 8) {
            OpenOMark(size: 16, arc: .rgb(0xe6f2ed), dot: .rgb(0xe8b03a))
            Text(text.uppercased()).font(.caption.weight(.semibold)).tracking(1).foregroundStyle(.white.opacity(0.75))
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .accessibilityHidden(true)
    }
}

/// A plain line on the field: the Mac is asleep, or too old.
struct FieldNote: View {
    let symbol: String
    let text: String
    /// It opens more (ADR-074's sheet): a chevron says so.
    var more = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Label(text, systemImage: symbol)
                .fixedSize(horizontal: false, vertical: true)
                .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            if more { Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.white.opacity(0.8)) }
        }
            .font(.footnote.weight(.medium)).foregroundStyle(.white)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.black.opacity(0.18), in: .rect(cornerRadius: 14, style: .continuous))
            .accessibilityIdentifier("new-loop-mac-note")
    }
}

private struct PaperLabel: View {
    let text: String
    var body: some View { SectionLabel(text: text) }
}

/// "After it: …", with the amber dot.
private struct After: View {
    let text: String
    var onField = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Circle().fill(onField ? Color.rgb(0xe8b03a) : Theme.amber).frame(width: 5, height: 5)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] + 3 }
            Text(text).font(.footnote).foregroundStyle(onField ? .white.opacity(0.72) : Theme.ink3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 2)
    }
}

/// Picked: the loop closes round the dot (the brand's "decided").
struct Picked: View {
    var onField = false
    @State private var closed = false

    var body: some View {
        OpenOMark(size: 22, look: closed ? .closed : .rest, arc: onField ? .rgb(0xe6f2ed) : nil)
            .padding(10)
            .onAppear { withAnimation(.spring(response: 0.35, dampingFraction: 0.6).delay(0.05)) { closed = true } }
            .accessibilityHidden(true)
    }
}

/// The identity's quiet tile colours: sage mist, kraft paper, amber.
enum TemplateTone {
    case mist, kraft, amber

    static func of(_ id: String) -> TemplateTone {
        switch id {
        case "brand", "financial-model", "hobby": .kraft
        case "event": .amber
        default: .mist
        }
    }

    var fill: Color {
        switch self {
        case .mist: Color(light: .rgb(0xe3eee9), dark: .rgb(0x23403a))
        case .kraft: Color(light: .rgb(0xefe7d8), dark: .rgb(0x3a3428))
        case .amber: Color(light: .rgb(0xfbefd2), dark: .rgb(0x3a3020))
        }
    }
}

/// A glyph on its tile.
struct LoopGlyphTile: View {
    let kind: LoopGlyph.Kind
    let id: String
    var tone: TemplateTone = .mist
    var size: CGFloat = 56

    var body: some View {
        LoopGlyph(kind: kind, id: id, size: size * 0.72)
            .frame(width: size, height: size)
            .background(tone.fill, in: .rect(cornerRadius: size * 0.26, style: .continuous))
    }
}
