import CoreImage
import CoreMedia
import Foundation
import InLoopKit
import os
import ReplayKit

private let log = Logger(subsystem: "com.intheloop.ios.broadcast", category: "screen")

/// Sharing your screen live with Claude (ADR-088): iOS's broadcast upload extension. While the
/// person shares, iOS hands it every frame of the screen. It keeps only the latest, downscaled
/// to `LiveLimits.pixels` tall, as one JPEG in the App Group (overwritten, never a second file),
/// with a status beside it (`LiveStatus`: a heartbeat, the frame's tiny signature and when the
/// screen last moved). The app picks which frames Claude sees and sends them; nothing leaves the
/// phone from here.
///
/// It runs only while a meeting is live on this phone and not paused (the App Group mark of
/// ADR-081), and stops when the app asks (the meeting's Stop, the meeting ending or pausing).
///
/// Memory: an extension like this has about 50 MB. One `CIContext`, no frame kept in memory
/// between calls, at most `LiveLimits.fps` frames looked at a second, and the work done on
/// ReplayKit's own queue so no buffer is held while another arrives.
final class SampleHandler: RPBroadcastSampleHandler, @unchecked Sendable {
    private let context = CIContext(options: [.cacheIntermediates: false, .name: "live-share"])
    private let folder = LiveShareFolder.shared()
    private let lock = NSLock()

    private var startedAt = Date()
    private var lastLook = CMTime.invalid
    private var lastCheck = Date.distantPast
    private var lastWrite = Date.distantPast
    private var status = LiveStatus(on: false, since: .now)
    /// The signature of the frame before (to tell when the screen is still moving), and of the
    /// frame on disk (so an unchanged screen isn't written again).
    private var previous: FrameSignature?
    private var written: FrameSignature?
    private var pressure: DispatchSourceMemoryPressure?
    /// A still screen sends no frames: this keeps the heartbeat going and checks the meeting.
    private var ticker: DispatchSourceTimer?
    private var finished = false
    /// The small picture the signature is read from, reused for every frame.
    private var thumb = [UInt8](repeating: 0, count: 64 * 128 * 4)

    // MARK: The broadcast

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        startedAt = Date()
        status = LiveStatus(on: true, since: startedAt)
        if let why = mayRun() {
            stop(why)
            return
        }
        try? folder?.writeStatus(status)
        listenForStop()
        watchMemory()
        tick()
        log.info("live share started")
    }

    override func broadcastFinished() {
        // iOS's own Stop (the red indicator); after ours, `end` has run already.
        end("You stopped sharing.")
        log.info("live share finished")
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with type: RPSampleBufferType) {
        guard type == .video, !finished else { return }
        let now = Date()
        // Is the meeting still on? Once a second, not every frame.
        if now.timeIntervalSince(lastCheck) >= 1 {
            lastCheck = now
            if let why = mayRun() { stop(why); return }
        }
        // At most `LiveLimits.fps` frames looked at a second.
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        if lastLook.isValid, CMTimeGetSeconds(CMTimeSubtract(pts, lastLook)) < 1 / LiveLimits.fps {
            heartbeat(now)
            return
        }
        lastLook = pts
        autoreleasepool { look(at: sampleBuffer, now: now) }
    }

    // MARK: One frame

    private func look(at sampleBuffer: CMSampleBuffer, now: Date) {
        guard let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        var image = CIImage(cvPixelBuffer: pixels)
        if let n = CMGetAttachment(sampleBuffer, key: RPVideoSampleOrientationKey as CFString, attachmentModeOut: nil) as? NSNumber,
           let o = CGImagePropertyOrientation(rawValue: n.uint32Value) {
            image = image.oriented(o)
        }
        let extent = image.extent
        guard extent.width > 0, extent.height > 0 else { return }

        // The signature: a small picture, averaged into the grid.
        let sig = signature(of: image)
        let moved = previous.map { sig.change(from: $0) > LiveFramePicker.Rules().same } ?? true
        previous = sig
        if moved {
            lock.lock()
            status.movedAt = now
            lock.unlock()
        }

        // The same screen as the one on disk: no new file, just the heartbeat.
        if let w = written, sig.change(from: w) == 0 {
            heartbeat(now)
            return
        }

        // The frame itself: at most `LiveLimits.pixels` tall, a JPEG with no metadata of note.
        let scale = min(1, CGFloat(LiveLimits.pixels) / extent.height)
        let scaled = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let options = [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): LiveLimits.quality]
        guard let jpeg = context.jpegRepresentation(of: scaled, colorSpace: space, options: options) else { return }
        do {
            try folder?.writeFrame(jpeg)
        } catch {
            log.error("couldn't write the frame: \(error.localizedDescription, privacy: .public)")
            return
        }
        written = sig
        let width = Int((extent.width * scale).rounded()), height = Int((extent.height * scale).rounded())
        write(now) { s in
            s.seq += 1
            s.at = now
            s.width = width
            s.height = height
            s.bytes = jpeg.count
            s.sig = Data(sig.cells).base64EncodedString()
        }
    }

    private func signature(of image: CIImage) -> FrameSignature {
        let e = image.extent
        let w = 64, h = 128
        let small = image
            .transformed(by: CGAffineTransform(translationX: -e.minX, y: -e.minY))
            .applyingFilter("CILanczosScaleTransform", parameters: [
                kCIInputScaleKey: CGFloat(h) / e.height,
                kCIInputAspectRatioKey: (CGFloat(w) / e.width) / (CGFloat(h) / e.height),
            ])
        thumb.withUnsafeMutableBytes { buf in
            context.render(small, toBitmap: buf.baseAddress!, rowBytes: w * 4,
                           bounds: CGRect(x: 0, y: 0, width: w, height: h), format: .RGBA8, colorSpace: nil)
        }
        return thumb.withUnsafeBufferPointer { FrameSignature.rgba($0, width: w, height: h, rowBytes: w * 4) }
    }

    private func heartbeat(_ now: Date) {
        if now.timeIntervalSince(lastWrite) >= LiveLimits.heartbeat { write(now) }
    }

    /// The status, with the heartbeat. Frames, the ticker and memory warnings come on
    /// different queues, so every change to `status` happens under the lock.
    private func write(_ now: Date, _ change: (inout LiveStatus) -> Void = { _ in }) {
        lock.lock()
        defer { lock.unlock() }
        guard !finished else { return }
        change(&status)
        status.alive = now
        lastWrite = now
        try? folder?.writeStatus(status)
    }

    private func tick() {
        let t = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        t.schedule(deadline: .now() + LiveLimits.heartbeat, repeating: LiveLimits.heartbeat)
        t.setEventHandler { [weak self] in
            guard let self else { return }
            if let why = self.mayRun() { self.stop(why); return }
            self.heartbeat(Date())
        }
        t.resume()
        ticker = t
    }

    // MARK: Stopping

    private func mayRun() -> String? {
        liveShareMayRun(mark: LiveMeetingMark.load(), stopAsked: folder?.stopRequested(), startedAt: startedAt)
    }

    /// Ends the broadcast; iOS shows `why` in its alert.
    private func stop(_ why: String) {
        lock.lock()
        let already = finished
        lock.unlock()
        guard !already else { return }
        end(why)
        finishBroadcastWithError(NSError(domain: "InLoopBroadcast", code: 1, userInfo: [NSLocalizedDescriptionKey: why]))
    }

    private func end(_ why: String) {
        lock.lock()
        defer { lock.unlock() }
        guard !finished else { return }
        finished = true
        pressure?.cancel()
        pressure = nil
        ticker?.cancel()
        ticker = nil
        CFNotificationCenterRemoveEveryObserver(CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque())
        var s = status
        s.on = false
        s.alive = Date()
        s.ended = why
        s.sig = nil
        folder?.finish(s)
    }

    /// The app's Stop when the screen isn't changing (no frames come then): a Darwin
    /// notification, besides the file checked with every frame.
    private func listenForStop() {
        let me = Unmanaged.passUnretained(self).toOpaque()
        CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), me, { _, observer, _, _, _ in
            guard let observer else { return }
            let handler = Unmanaged<SampleHandler>.fromOpaque(observer).takeUnretainedValue()
            if let why = handler.mayRun() { handler.stop(why) }
        }, LiveLimits.stopNotification as CFString, nil, .deliverImmediately)
    }

    /// iOS warning the extension about memory: counted in the status for the app's log.
    private func watchMemory() {
        let source = DispatchSource.makeMemoryPressureSource(eventMask: [.warning, .critical], queue: .global(qos: .utility))
        source.setEventHandler { [weak self] in
            guard let self else { return }
            log.warning("memory pressure in the broadcast extension")
            self.write(Date()) { $0.memoryWarnings += 1 }
        }
        source.resume()
        pressure = source
    }
}
