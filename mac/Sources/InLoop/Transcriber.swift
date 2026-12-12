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

  /// Whether this Mac has Apple's on-device English model. Unlike `available`, this doesn't wait
  /// on speech permission: macOS answers it before the permission is asked (checked on the Mac
  /// mini, B17: en-US true, en-GB and fr-FR without their model false, all while not yet asked),
  /// so the pre-join can tell "no model" apart from "not asked yet".
  var onDevice: Bool { recognizer?.supportsOnDeviceRecognition ?? false }

  static var permission: String {
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized: return "granted"
    case .notDetermined: return "prompt"
    default: return "denied"
    }
  }

  /// True when a terminal (or any process but launchd) started this binary. macOS then holds the
  /// terminal responsible for privacy prompts, and asking for speech recognition kills the app
  /// with a TCC "NSSpeechRecognitionUsageDescription" crash, even though our Info.plist has it.
  /// Apps opened from Finder, the Dock or `open` are children of launchd (pid 1).
  static let launchedFromTerminal = getppid() != 1

  static func requestAccess(_ done: @escaping (Bool) -> Void) {
    guard !launchedFromTerminal else { return done(false) }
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

  /// Recognition while the person is still talking (ADR-071): their words so far come back as
  /// they're said, and the final words are ready moments after they stop, instead of the whole
  /// utterance being recognized only then. Nil when Apple's recognizer can't be used.
  func live(onPartial: @escaping (String) -> Void) -> LiveRecognition? {
    guard let recognizer, available else { return nil }
    return LiveRecognition(recognizer: recognizer, format: format, hints: hints, onPartial: onPartial) {
      [weak self] e in if Self.isDictationOff(e) { self?.dictationOff = true }
    }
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

/// One utterance being recognized as it's said. Main thread only.
final class LiveRecognition {
  private let req = SFSpeechAudioBufferRecognitionRequest()
  private var task: SFSpeechRecognitionTask?
  private let format: AVAudioFormat
  private var result: Result<String, Error>?
  private var waiting: ((Result<String, Error>) -> Void)?
  private var lastPartial = ""
  private var ended = false
  /// Held by itself from `finish` until it settles: the app lets go of it when the person stops,
  /// and the recognizer's callbacks hold it only weakly (Codex review).
  private var finishing: LiveRecognition?

  init(
    recognizer: SFSpeechRecognizer, format: AVAudioFormat, hints: [String],
    onPartial: @escaping (String) -> Void, onError: @escaping (Error) -> Void
  ) {
    self.format = format
    req.requiresOnDeviceRecognition = true
    req.shouldReportPartialResults = true
    req.addsPunctuation = true
    req.taskHint = .dictation
    req.contextualStrings = Array(hints.prefix(100))
    task = recognizer.recognitionTask(with: req) { [weak self] r, error in
      DispatchQueue.main.async {
        guard let self, self.result == nil else { return }
        if let r {
          let text = r.bestTranscription.formattedString
          if r.isFinal {
            self.settle(.success(text))
          } else if !self.ended, !text.isEmpty, text != self.lastPartial {
            self.lastPartial = text
            onPartial(text)
          }
        } else if let error {
          onError(error)
          // "No speech detected" is an empty turn, not a failure.
          let ns = error as NSError
          let empty = ns.domain == "kAFAssistantErrorDomain" && [1110, 203].contains(ns.code)
          self.settle(empty ? .success("") : .failure(error))
        }
      }
    }
  }

  func append(_ samples: [Float]) {
    guard !ended, !samples.isEmpty,
      let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)),
      let ch = buf.floatChannelData
    else { return }
    buf.frameLength = AVAudioFrameCount(samples.count)
    samples.withUnsafeBufferPointer { ch[0].update(from: $0.baseAddress!, count: samples.count) }
    req.append(buf)
  }

  /// The person stopped: the final words, once the recognizer has them. If it's slow to say,
  /// the last words it heard stand (they're what the person saw on screen).
  func finish(_ done: @escaping (Result<String, Error>) -> Void) {
    ended = true
    req.endAudio()
    if let result { return done(result) }
    waiting = done
    finishing = self
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
      guard let self, self.result == nil else { return }
      Log.write("[voice] live recognition slow; using its last words")
      self.task?.cancel()
      self.settle(self.lastPartial.isEmpty
        ? .failure(NSError(domain: "InLoop", code: 3, userInfo: [NSLocalizedDescriptionKey: "recognition timed out"]))
        : .success(self.lastPartial))
    }
  }

  /// Not a turn after all.
  func cancel() {
    ended = true
    result = .success("")
    waiting = nil
    finishing = nil
    task?.cancel()
  }

  private func settle(_ r: Result<String, Error>) {
    guard result == nil else { return }
    result = r
    let w = waiting
    waiting = nil
    w?(r)
    finishing = nil
  }
}
