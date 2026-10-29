import Foundation
import SpeexDSP

/// Software echo cancellation (SpeexDSP, ADR-014) for when Apple's voice processing can't run
/// on the current devices, such as a USB webcam mic with separate speakers. It's given what the
/// app is playing (the reference) and what the mic hears, and subtracts the one from the other,
/// with the preprocessor removing what's left of the echo and steady background noise.
///
/// 16 kHz mono, 20 ms frames. Not thread-safe: call both sides from one queue.
final class EchoCanceller {
  static let rate = 16000
  static let frame = 320
  private let echo: OpaquePointer
  private let pre: OpaquePointer
  private var playBuf: [Float] = []
  private var capBuf: [Float] = []
  private var outQueue: [Float] = []

  /// `tailMs`: how long an echo can take to come back (speaker → room → mic, plus device
  /// buffers). Longer handles more latency and bigger rooms, at some cost in adaptation speed.
  init(tailMs: Int = 400) {
    echo = speex_echo_state_init(Int32(Self.frame), Int32(Self.rate * tailMs / 1000))
    var r = Int32(Self.rate)
    speex_echo_ctl(echo, SPEEX_ECHO_SET_SAMPLING_RATE, &r)
    pre = speex_preprocess_state_init(Int32(Self.frame), Int32(Self.rate))
    speex_preprocess_ctl(pre, SPEEX_PREPROCESS_SET_ECHO_STATE, UnsafeMutableRawPointer(echo))
    var on: Int32 = 1
    speex_preprocess_ctl(pre, SPEEX_PREPROCESS_SET_DENOISE, &on)
    // Stronger residual-echo suppression than the default, since the host's voice leaking
    // through is worse than a slightly ducked interruption.
    var suppress: Int32 = -50
    var suppressActive: Int32 = -20
    speex_preprocess_ctl(pre, SPEEX_PREPROCESS_SET_ECHO_SUPPRESS, &suppress)
    speex_preprocess_ctl(pre, SPEEX_PREPROCESS_SET_ECHO_SUPPRESS_ACTIVE, &suppressActive)
  }

  deinit {
    speex_preprocess_state_destroy(pre)
    speex_echo_state_destroy(echo)
  }

  /// What the speakers are playing, as it's rendered.
  func playback(_ samples: [Float]) {
    playBuf.append(contentsOf: samples)
    var frame = [spx_int16_t](repeating: 0, count: Self.frame)
    while playBuf.count >= Self.frame {
      for i in 0..<Self.frame { frame[i] = Self.toInt16(playBuf[i]) }
      playBuf.removeFirst(Self.frame)
      speex_echo_playback(echo, &frame)
    }
  }

  /// What the mic heard, with the echo removed. Returns whole frames only (the rest waits).
  func capture(_ samples: [Float]) -> [Float] {
    capBuf.append(contentsOf: samples)
    var input = [spx_int16_t](repeating: 0, count: Self.frame)
    var output = [spx_int16_t](repeating: 0, count: Self.frame)
    while capBuf.count >= Self.frame {
      for i in 0..<Self.frame { input[i] = Self.toInt16(capBuf[i]) }
      capBuf.removeFirst(Self.frame)
      speex_echo_capture(echo, &input, &output)
      speex_preprocess_run(pre, &output)
      outQueue.append(contentsOf: output.map { Float($0) / 32768 })
    }
    let out = outQueue
    outQueue.removeAll(keepingCapacity: true)
    return out
  }

  func reset() {
    speex_echo_state_reset(echo)
    playBuf.removeAll()
    capBuf.removeAll()
  }

  private static func toInt16(_ v: Float) -> spx_int16_t {
    spx_int16_t(max(-1, min(1, v)) * 32767)
  }
}
