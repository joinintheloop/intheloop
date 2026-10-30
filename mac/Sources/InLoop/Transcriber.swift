import AVFoundation
import Speech

/// Speech to text on this Mac with Apple's recognizer, so the packaged app needs no whisper.cpp
/// install. On-device only: if this Mac can't recognize speech locally, `available` is false and
/// the audio goes to the service's whisper.cpp instead (dev setups have it).
final class Transcriber {
  private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
  private let format = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
  /// Words that help recognition: the project's name, people and places from the plan.
  var hints: [String] = []

  /// Apple's recognizer refuses everything while Siri and Dictation are off in System Settings.
  /// Once it says so, stop asking it for the rest of this launch.
  private(set) var dictationOff = false

  static func isDictationOff(_ e: Error) -> Bool {
    let ns = e as NSError
    return ns.domain == "kLSRErrorDomain" && ns.code == 201
  }

  var available: Bool {
    guard !dictationOff else { return false }
    guard let r = recognizer, r.isAvailable, r.supportsOnDeviceRecognition else { return false }
    return SFSpeechRecognizer.authorizationStatus() == .authorized
  }

  static var permission: String {
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized: return "granted"
    case .notDetermined: return "prompt"
    default: return "denied"
    }
  }

  static func requestAccess(_ done: @escaping (Bool) -> Void) {
    SFSpeechRecognizer.requestAuthorization { s in
      DispatchQueue.main.async { done(s == .authorized) }
    }
  }

  /// Whether Apple's recognizer will take speech right now: "ok", "dictation-off" (Siri and
  /// Dictation are off in System Settings), or "unavailable" (no permission, or no on-device
  /// model). macOS keeps no readable Dictation setting, so this recognizes a moment of silence
  /// and reads the answer; the refusal comes back at once.
  func check(_ done: @escaping (String) -> Void) {
    dictationOff = false
    guard available else { return done("unavailable") }
    var answered = false
    let answer = { (s: String) in
      guard !answered else { return }
      answered = true
      done(s)
    }
    transcribe([Float](repeating: 0, count: 8000)) { r in
      if case .failure(let e) = r, Self.isDictationOff(e) { answer("dictation-off") } else { answer("ok") }
    }
    // A recognizer that never answers isn't a reason to warn anyone.
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { answer("ok") }
  }

  /// 16 kHz mono samples in, text out ('' if nothing was recognized).
  func transcribe(_ samples: [Float], done: @escaping (Result<String, Error>) -> Void) {
    guard let recognizer, available,
      let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)),
      let ch = buf.floatChannelData
    else {
      return done(.failure(NSError(domain: "InLoop", code: 2, userInfo: [NSLocalizedDescriptionKey: "speech recognition unavailable"])))
    }
    buf.frameLength = AVAudioFrameCount(samples.count)
    samples.withUnsafeBufferPointer { ch[0].update(from: $0.baseAddress!, count: samples.count) }
    let req = SFSpeechAudioBufferRecognitionRequest()
    req.requiresOnDeviceRecognition = true
    req.shouldReportPartialResults = false
    req.addsPunctuation = true
    req.taskHint = .dictation
    req.contextualStrings = Array(hints.prefix(100))
    req.append(buf)
    req.endAudio()
    var finished = false
    recognizer.recognitionTask(with: req) { result, error in
      guard !finished else { return }
      if let result, result.isFinal {
        finished = true
        DispatchQueue.main.async { done(.success(result.bestTranscription.formattedString)) }
      } else if let error {
        finished = true
        // "No speech detected" is an empty turn, not a failure.
        let ns = error as NSError
        if Self.isDictationOff(error) { self.dictationOff = true }
        let empty = ns.domain == "kAFAssistantErrorDomain" && [1110, 203].contains(ns.code)
        DispatchQueue.main.async { done(empty ? .success("") : .failure(error)) }
      }
    }
  }
}
