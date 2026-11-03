import InLoopKit
import SwiftUI
import UIKit

/// What's on stage, the way a screen share shows on a call: the Mac's picture of the page at
/// phone width (pinch to zoom, scroll, tap to point), a before and an after to swipe between,
/// or, for a slide, a note or the agenda, the words drawn here. Claude's mark (a loop, or an
/// underline under a line of text, with the orb's dot) sits where it's pointing.
struct StageView: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting
    /// Any touch on the stage (landscape shows the controls again).
    var touched: () -> Void = {}
    @State private var waitedLong = false
    /// The last picture that was on screen: it stays up while the next one loads.
    @State private var lastShown: StageImage?

    var body: some View {
        let current = meeting.stagePicture.flatMap { ready($0) ? $0 : nil }
        // The last picture stays up only while the next one is coming; if it fails (or the Mac
        // takes too long) the stage's words take its place (Codex review).
        let shown = current ?? ((meeting.stagePicturePending && !waitedLong) ? lastShown.flatMap { ready($0) ? $0 : nil } : nil)
        ZStack {
            if case let .screen(id, box)? = meeting.stage, let image = model.screen(id) {
                // ADR-081: your own screenshot, from this phone's copy, with Claude's box on it.
                screenView(id: id, box: box, image: image)
                    .id("screen-\(id)")
                    .transition(.opacity)
            } else if let shown {
                pictureView(shown)
                    .id(shown.key)
                    .transition(.opacity)
            } else {
                NativeStage(stage: meeting.stage,
                            waiting: meeting.stage == nil || (meeting.stage?.hasPicture == true && !waitedLong),
                            plan: meeting.plan)
                    .transition(.opacity)
            }
            if shown != nil, current == nil || meeting.stagePicturePending {
                Updating().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).padding(12)
            }
        }
        .onChange(of: current?.key) { _, _ in if let current { lastShown = current } }
        .onAppear { if let current { lastShown = current } }
        .animation(.easeOut(duration: 0.3), value: meeting.stagePicture?.key)
        .task(id: meeting.stagePicture?.key) {
            if let p = meeting.stagePicture { await model.loadPicture(p) }
        }
        // A Mac that can't make pictures (or a slow one): the words, after a moment.
        .task(id: meeting.stage) {
            waitedLong = false
            try? await Task.sleep(for: .seconds(8))
            waitedLong = true
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("On stage: \(meeting.stage?.headline ?? "nothing yet")")
    }

    private func ready(_ p: StageImage) -> Bool {
        p.parts.allSatisfy { model.picture(p.key, $0.name) != nil }
    }

    @ViewBuilder private func pictureView(_ p: StageImage) -> some View {
        @Bindable var model = model
        if p.parts.count > 1 {
            // Before and after: swipe between them, the after first (it's what's new).
            TabView(selection: $model.stageSide) {
                ForEach(p.parts) { part in
                    canvas(p, part).tag(part.name)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .overlay(alignment: .top) { SidePicker(parts: p.parts.map(\.name), side: $model.stageSide).padding(.top, 10) }
            .onAppear { model.stageSide = p.parts.last?.name ?? "after" }
            .onChange(of: p.key) { _, _ in model.stageSide = p.parts.last?.name ?? "after" }
        } else if let part = p.parts.first {
            canvas(p, part)
        }
    }

    /// A screenshot you sent (ADR-081): zoom and scroll as a page; a tap points at a spot on it,
    /// which goes with your next line in words.
    private func screenView(id: String, box: Box?, image: UIImage) -> some View {
        // In the stage's page units (a phone's 390 wide), as the Mac's pictures are: the stage
        // fits that width, and Claude's box and your taps are in the same units.
        let size = CGSize(width: 390, height: 390 * image.size.height / max(image.size.width, 1))
        let part = StageImage.Part(name: "screen", width: size.width, height: size.height, scale: image.size.width / 390,
                                   target: screenTarget(box, width: size.width, height: size.height))
        let pin = model.pointing.flatMap { $0.key == "screen:\(id)" ? $0 : nil }
        return ZoomableStage(image: image, part: part, focus: "screen/\(id)/\(box.map { "\($0.x),\($0.y)" } ?? "")", pin: pin,
                             onTap: { x, y in
                                 touched()
                                 model.pointAtScreen(id, x: x, y: y, size: size)
                             },
                             onTouch: touched)
            .overlay(alignment: .topLeading) { ScreenChip().padding(10) }
            .accessibilityLabel("Your screen, as you sent it")
            .accessibilityIdentifier("stage-screen")
            .accessibilityHint("Tap a spot to point at it. Pinch to zoom.")
    }

    private func canvas(_ p: StageImage, _ part: StageImage.Part) -> some View {
        let pin = model.pointing.flatMap { $0.key == p.key && $0.part == part.name ? $0 : nil }
        return ZoomableStage(
            image: model.picture(p.key, part.name) ?? UIImage(),
            part: part,
            focus: "\(p.key)/\(part.name)",
            pin: pin,
            onTap: { x, y in
                touched()
                Task { await model.point(key: p.key, part: part.name, x: x, y: y) }
            },
            onTouch: touched
        )
        .accessibilityLabel(p.parts.count > 1 ? (part.name == "before" ? "Before" : "After") : "The page")
        .accessibilityHint("Tap a spot to point at it. Pinch to zoom.")
    }
}

/// "Your screen" over a screenshot you sent, and that only you chose to send it.
private struct ScreenChip: View {
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "iphone").font(.caption2.weight(.semibold))
            Text("Your screen").font(.caption2.weight(.semibold))
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background(.black.opacity(0.6), in: .capsule)
        .accessibilityHidden(true)
    }
}

private struct Updating: View {
    var body: some View {
        HStack(spacing: 6) {
            ProgressView().controlSize(.mini).tint(.white)
            Text("Updating").font(.caption2.weight(.semibold)).foregroundStyle(.white)
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background(.black.opacity(0.55), in: .capsule)
        .accessibilityLabel("Claude is updating the picture")
    }
}

/// Before | After, over the pager.
private struct SidePicker: View {
    let parts: [String]
    @Binding var side: String

    var body: some View {
        HStack(spacing: 2) {
            ForEach(parts, id: \.self) { p in
                Button { withAnimation(.easeOut(duration: 0.25)) { side = p } } label: {
                    Text(p == "before" ? "Before" : "After")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(side == p ? Theme.call : .white)
                        .padding(.horizontal, 14).padding(.vertical, 7)
                        .background(side == p ? Color.white : .clear, in: .capsule)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(side == p ? .isSelected : [])
            }
        }
        .padding(3)
        .background(.black.opacity(0.55), in: .capsule)
    }
}

/// A stage the phone draws: a slide, a note, the agenda, the changes, or what's coming while
/// the picture is on its way.
struct NativeStage: View {
    let stage: StageItem?
    var waiting = false
    /// Before anything is on stage, the plan shows (the Mac's ready board): what the meeting
    /// will cover, while the captions say Claude is opening it.
    var plan: MeetingPlan?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if stage == nil, let plan, !plan.segments.isEmpty {
                planBoard(plan)
            } else if let stage {
                Text(stage.label.uppercased())
                    .font(.caption.weight(.bold)).tracking(1).foregroundStyle(Theme.callPine)
                Text(stage.headline)
                    .font(Theme.heading(.title))
                    .foregroundStyle(Theme.callInk)
                    .fixedSize(horizontal: false, vertical: true)
                    .lineLimit(4)
                ForEach(Array(stage.lines.prefix(5).enumerated()), id: \.offset) { _, line in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Circle().fill(Theme.callPine).frame(width: 5, height: 5).alignmentGuide(.firstTextBaseline) { $0[.bottom] + 5 }
                        Text(line).font(.body).foregroundStyle(Theme.callInk2).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            if waiting, stage != nil || plan?.segments.isEmpty != false {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small).tint(Theme.callInk2)
                    Text(stage == nil ? "Claude is setting up the stage" : "Getting the picture from your Mac")
                        .font(.footnote).foregroundStyle(Theme.callInk2)
                }
                .padding(.top, 4)
            }
        }
        .padding(28)
        .frame(maxWidth: 560, maxHeight: .infinity, alignment: .leading)
        .frame(maxWidth: .infinity)
    }

    /// "Today", the story if there is one, and the parts in order, numbered.
    @ViewBuilder private func planBoard(_ plan: MeetingPlan) -> some View {
        Text("TODAY").font(.caption.weight(.bold)).tracking(1).foregroundStyle(Theme.callPine)
        Text(plan.story ?? "Today\u{2019}s plan")
            .font(Theme.heading(.title2))
            .foregroundStyle(Theme.callInk)
            .fixedSize(horizontal: false, vertical: true)
            .lineLimit(4)
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(plan.segments.prefix(7).enumerated()), id: \.offset) { i, s in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text("\(i + 1)").font(.footnote.weight(.semibold).monospacedDigit()).foregroundStyle(Theme.callPine)
                        .frame(minWidth: 14, alignment: .trailing)
                    Text(s.title).font(.body).foregroundStyle(Theme.callInk2).fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Today's plan")
    }
}

// MARK: - The zoomable picture

/// A UIScrollView around the picture: fit to width, pinch to zoom, double tap to zoom in or out,
/// scroll a tall page, and tap to point. Claude's mark and your pin are drawn in the picture's
/// own CSS pixels, so they stay on their element at any zoom.
struct ZoomableStage: UIViewRepresentable {
    let image: UIImage
    let part: StageImage.Part
    /// Changes when a new picture arrives: the stage scrolls to what Claude points at.
    let focus: String
    let pin: AppModel.Pointing?
    let onTap: (Double, Double) -> Void
    let onTouch: () -> Void

    func makeUIView(context: Context) -> StageScrollView { StageScrollView() }

    func updateUIView(_ v: StageScrollView, context: Context) {
        v.onTap = onTap
        v.onTouch = onTouch
        v.show(image: image, size: CGSize(width: part.width, height: part.height), focus: focus, target: part.target)
        v.overlay.pin = pin.map { (CGPoint(x: $0.x, y: $0.y), $0.box.map { CGRect(x: $0.x, y: $0.y, width: $0.w, height: $0.h) }) }
    }
}

final class StageScrollView: UIScrollView, UIScrollViewDelegate {
    let content = UIView()
    let imageView = UIImageView()
    let overlay = StageOverlay()
    var onTap: ((Double, Double) -> Void)?
    var onTouch: (() -> Void)?
    private var css = CGSize(width: 390, height: 844)
    private var focus = ""
    private var target: CGRect?
    private var needsFocus = false
    private var lastWidth: CGFloat = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        delegate = self
        backgroundColor = .clear
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = true
        indicatorStyle = .white
        decelerationRate = .fast
        contentInsetAdjustmentBehavior = .never
        bouncesZoom = true
        imageView.contentMode = .scaleToFill
        imageView.layer.minificationFilter = .trilinear
        content.addSubview(imageView)
        content.addSubview(overlay)
        addSubview(content)
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        let double = UITapGestureRecognizer(target: self, action: #selector(doubleTapped(_:)))
        double.numberOfTapsRequired = 2
        tap.require(toFail: double)
        addGestureRecognizer(tap)
        addGestureRecognizer(double)
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(image: UIImage, size: CGSize, focus: String, target: Box?) {
        if imageView.image !== image { imageView.image = image }
        let t = target.map { CGRect(x: $0.x, y: $0.y, width: $0.w, height: $0.h) }
        guard focus != self.focus || size != css else {
            if overlay.target != t { overlay.target = t }
            return
        }
        self.focus = focus
        css = size
        self.target = t
        zoomScale = 1
        content.frame = CGRect(origin: .zero, size: size)
        imageView.frame = content.bounds
        overlay.frame = content.bounds
        overlay.target = t
        contentSize = size
        needsFocus = true
        setNeedsLayout()
    }

    /// Fit the page's width, but in landscape barely bigger than on a phone: it's a phone-width
    /// page, and more of it in view beats bigger type (pinch for that).
    private var fitScale: CGFloat {
        guard css.width > 0, bounds.width > 0 else { return 1 }
        return min(bounds.width / css.width, 1.15)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let fit = fitScale
        if minimumZoomScale != fit || bounds.width != lastWidth {
            let wasFit = abs(zoomScale - minimumZoomScale) < 0.01 || lastWidth == 0
            minimumZoomScale = fit
            maximumZoomScale = max(fit * 4, 3)
            if wasFit || zoomScale < fit { zoomScale = fit }
            lastWidth = bounds.width
        }
        center()
        if needsFocus, bounds.height > 0 {
            needsFocus = false
            scrollToTarget(animated: false)
        }
    }

    /// Puts what Claude points at about two fifths of the way down; the top of the page otherwise.
    private func scrollToTarget(animated: Bool) {
        var y: CGFloat = 0
        if let t = target {
            y = t.midY * zoomScale - bounds.height * 0.4
        }
        let maxY = max(0, contentSize.height - bounds.height + contentInset.bottom)
        setContentOffset(CGPoint(x: contentOffset.x, y: min(max(-contentInset.top, y), maxY)), animated: animated)
    }

    private func center() {
        let w = css.width * zoomScale
        let h = css.height * zoomScale
        let dx = max(0, (bounds.width - w) / 2)
        let dy = max(0, (bounds.height - h) / 2)
        let inset = UIEdgeInsets(top: dy, left: dx, bottom: dy, right: dx)
        if contentInset != inset { contentInset = inset }
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { content }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { center() }
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { onTouch?() }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        let p = g.location(in: content)
        guard content.bounds.contains(p) else { onTouch?(); return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onTap?(p.x, p.y)
    }

    @objc private func doubleTapped(_ g: UITapGestureRecognizer) {
        onTouch?()
        if zoomScale > minimumZoomScale * 1.2 {
            setZoomScale(minimumZoomScale, animated: true)
        } else {
            let p = g.location(in: content)
            let scale = minimumZoomScale * 2.2
            let size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
            zoom(to: CGRect(x: p.x - size.width / 2, y: p.y - size.height / 2, width: size.width, height: size.height), animated: true)
        }
    }
}

/// Claude's mark and your pin, drawn over the picture.
final class StageOverlay: UIView {
    private let loopHalo = CAShapeLayer()
    private let loop = CAShapeLayer()
    private let dot = CAGradientLayer()
    private let dotMask = CAShapeLayer()
    private let ringHalo = CAShapeLayer()
    private let ring = CAShapeLayer()
    private let pinBox = CAShapeLayer()

    static let amber = UIColor(red: 0xe0 / 255, green: 0xa4 / 255, blue: 0x22 / 255, alpha: 1)
    static let mint = UIColor(red: 0x67 / 255, green: 0xb8 / 255, blue: 0xa4 / 255, alpha: 1)

    /// Where Claude is pointing.
    var target: CGRect? { didSet { if oldValue != target { drawTarget() } } }
    /// Where you tapped, and the element the Mac found there.
    var pin: (CGPoint, CGRect?)? {
        didSet {
            if oldValue?.0 != pin?.0 || oldValue?.1 != pin?.1 { drawPin(fresh: oldValue?.0 != pin?.0) }
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        for l in [loopHalo, loop, ringHalo, ring, pinBox] {
            l.fillColor = UIColor.clear.cgColor
            l.lineCap = .round
            l.lineJoin = .round
            layer.addSublayer(l)
        }
        loopHalo.strokeColor = UIColor.black.withAlphaComponent(0.28).cgColor
        loopHalo.lineWidth = 6
        loop.strokeColor = Self.amber.cgColor
        loop.lineWidth = 3
        ringHalo.strokeColor = UIColor.black.withAlphaComponent(0.3).cgColor
        ringHalo.lineWidth = 5
        ring.strokeColor = UIColor.white.cgColor
        ring.lineWidth = 3
        ring.fillColor = Self.mint.withAlphaComponent(0.18).cgColor
        // White with a dark edge reads on any page, a green button included.
        pinBox.strokeColor = UIColor.white.cgColor
        pinBox.fillColor = Self.mint.withAlphaComponent(0.16).cgColor
        pinBox.shadowColor = UIColor.black.cgColor
        pinBox.shadowOpacity = 0.5
        pinBox.shadowRadius = 2
        pinBox.shadowOffset = .zero
        pinBox.lineWidth = 2.5
        // The orb's dot: the orb's own colors, with a white edge.
        dot.colors = [UIColor(red: 0xb7 / 255, green: 0xd9 / 255, blue: 0xc5 / 255, alpha: 1).cgColor,
                      UIColor(red: 0x3f / 255, green: 0x75 / 255, blue: 0x63 / 255, alpha: 1).cgColor]
        dot.type = .radial
        dot.startPoint = CGPoint(x: 0.32, y: 0.25)
        dot.endPoint = CGPoint(x: 1, y: 1)
        dot.borderColor = UIColor.white.cgColor
        dot.borderWidth = 2
        dot.shadowColor = UIColor.black.cgColor
        dot.shadowOpacity = 0.35
        dot.shadowRadius = 3
        dot.shadowOffset = CGSize(width: 0, height: 1)
        dot.isHidden = true
        layer.addSublayer(dot)
    }

    required init?(coder: NSCoder) { fatalError() }

    private func drawTarget() {
        guard let t = target, t.width > 0, t.height > 0 else {
            loop.path = nil
            loopHalo.path = nil
            dot.isHidden = true
            return
        }
        let path: UIBezierPath
        var dotAt: CGPoint
        if t.height < 44, t.width > t.height * 3 {
            // A line of text: underlined, slightly hand-drawn.
            let y = t.maxY + 5
            path = UIBezierPath()
            path.move(to: CGPoint(x: t.minX - 2, y: y + 1))
            path.addQuadCurve(to: CGPoint(x: t.maxX + 2, y: y - 1), controlPoint: CGPoint(x: t.midX, y: y + 4))
            dotAt = CGPoint(x: t.minX - 10, y: y)
        } else {
            // Anything else: looped, with a little room.
            let r = t.insetBy(dx: -8, dy: -7)
            path = UIBezierPath(roundedRect: r, cornerRadius: min(r.height / 2, 18))
            dotAt = CGPoint(x: r.minX + 4, y: r.minY + 4)
        }
        dotAt.x = max(9, dotAt.x)
        loop.path = path.cgPath
        loopHalo.path = path.cgPath
        let draw = CABasicAnimation(keyPath: "strokeEnd")
        draw.fromValue = 0
        draw.toValue = 1
        draw.duration = UIAccessibility.isReduceMotionEnabled ? 0 : 0.55
        draw.timingFunction = CAMediaTimingFunction(name: .easeOut)
        loop.add(draw, forKey: "draw")
        loopHalo.add(draw, forKey: "draw")
        let d: CGFloat = 16
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        dot.frame = CGRect(x: dotAt.x - d / 2, y: dotAt.y - d / 2, width: d, height: d)
        dot.cornerRadius = d / 2
        dot.isHidden = false
        CATransaction.commit()
        let land = CASpringAnimation(keyPath: "transform.scale")
        land.fromValue = 0.2
        land.toValue = 1
        land.damping = 11
        land.duration = land.settlingDuration
        dot.add(land, forKey: "land")
    }

    private func drawPin(fresh: Bool) {
        guard let (p, box) = pin else {
            ring.path = nil
            ringHalo.path = nil
            pinBox.path = nil
            return
        }
        let r: CGFloat = 15
        let circle = UIBezierPath(ovalIn: CGRect(x: p.x - r, y: p.y - r, width: r * 2, height: r * 2))
        ring.path = circle.cgPath
        ringHalo.path = circle.cgPath
        if fresh, !UIAccessibility.isReduceMotionEnabled {
            let pop = CASpringAnimation(keyPath: "transform.scale")
            pop.fromValue = 0.4
            pop.toValue = 1
            pop.damping = 12
            pop.duration = pop.settlingDuration
            // Scale around the tap, not the overlay's corner.
            for l in [ring, ringHalo] {
                l.frame = bounds
                l.anchorPoint = CGPoint(x: p.x / max(bounds.width, 1), y: p.y / max(bounds.height, 1))
                l.frame = bounds
                l.add(pop, forKey: "pop")
            }
        }
        if let box, box.width > 0 {
            pinBox.path = UIBezierPath(roundedRect: box.insetBy(dx: -3, dy: -3), cornerRadius: 6).cgPath
        } else {
            pinBox.path = nil
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        for l in [loopHalo, loop, pinBox] { l.frame = bounds }
    }
}
