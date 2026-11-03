import InLoopKit
import SwiftUI
#if canImport(VisionKit)
import VisionKit
#endif

/// Pair's camera: point it at the QR code the Mac shows. Only an `inloop://pair` link is taken;
/// any other code is ignored. Where there's no camera (the simulator) or no permission, it says
/// so and the link can still be pasted.
struct ScannerSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var problem: String?
    @State private var busy = false

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if Self.available {
                QRScanner { found in take(found) }.ignoresSafeArea()
            }
            VStack(spacing: 0) {
                HStack {
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(.body.weight(.bold)).foregroundStyle(.white)
                            .frame(width: 40, height: 40).background(.white.opacity(0.18), in: .circle)
                    }
                    .accessibilityLabel("Close")
                }
                .padding(.horizontal, 20).padding(.top, 12)
                Spacer()
                RoundedRectangle(cornerRadius: 28, style: .continuous)
                    .strokeBorder(.white.opacity(0.9), style: StrokeStyle(lineWidth: 3, dash: Self.available ? [] : [10, 8]))
                    .frame(width: 250, height: 250)
                    .overlay {
                        if busy { ProgressView().tint(.white).controlSize(.large) }
                        else if !Self.available {
                            Image(systemName: "qrcode").font(.system(size: 64, weight: .light)).foregroundStyle(.white.opacity(0.35))
                        }
                    }
                    .accessibilityHidden(true)
                Spacer()
                VStack(spacing: 8) {
                    Text(Self.available ? "Point at the code on your Mac" : "No camera here")
                        .font(.headline).foregroundStyle(.white)
                    Text(problem ?? (Self.available
                        ? "In the Loop's Settings › Your phone › Pair a phone."
                        : "Open the link on this iPhone instead, or paste it on the Pair screen."))
                        .font(.subheadline).foregroundStyle(.white.opacity(0.75))
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 32).padding(.bottom, 40)
            }
        }
        .preferredColorScheme(.dark)
    }

    private func take(_ text: String) {
        guard !busy, Pairing.parse(text) != nil else { return }
        busy = true
        Task {
            if let p = await model.pair(with: text) {
                problem = p
                busy = false
            } else {
                dismiss()
            }
        }
    }

    static var available: Bool {
        #if canImport(VisionKit) && !targetEnvironment(simulator)
        DataScannerViewController.isSupported && DataScannerViewController.isAvailable
        #else
        false
        #endif
    }
}

#if canImport(VisionKit)
/// VisionKit's live scanner, QR codes only, reporting each payload it recognises.
struct QRScanner: UIViewControllerRepresentable {
    let found: @MainActor (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let vc = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                           qualityLevel: .balanced, isHighlightingEnabled: true)
        vc.delegate = context.coordinator
        try? vc.startScanning()
        return vc
    }

    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {}

    static func dismantleUIViewController(_ vc: DataScannerViewController, coordinator: Coordinator) {
        vc.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: @MainActor (String) -> Void
        init(found: @escaping @MainActor (String) -> Void) { self.found = found }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case let .barcode(code) in items {
                if let s = code.payloadStringValue { found(s) }
            }
        }
    }
}
#else
struct QRScanner: View {
    let found: @MainActor (String) -> Void
    var body: some View { Color.black }
}
#endif
