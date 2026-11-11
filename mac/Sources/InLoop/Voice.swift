import AVFoundation
import CoreAudio
import ObjCCatch

/// Native meeting audio. The microphone runs through Apple's voice processing (echo
/// cancellation, noise suppression), and the host's speech plays through the *same* engine, so
/// the canceller knows what it's hearing back. That's what allows listening while the host
/// talks, and interrupting it, instead of the Electron app's half duplex (mic paused while the
/// host speaks).
///
/// Speech detection is the same energy detector as src/app/renderer/src/mic.ts, on 16 kHz mono.
final class Voice: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
  private var engine = AVAudioEngine()
  private var player = AVAudioPlayerNode()
  /// The call's sounds (ADR-075): their own player on the same engine as Claude's voice, so the
  /// echo canceller hears them as it hears Claude.
  private var cuePlayer = AVAudioPlayerNode()
  private let cueFormat = AVAudioFormat(standardFormatWithSampleRate: CallSound.rate, channels: 1)!
  private let synth = AVSpeechSynthesizer()
  private let playFormat = AVAudioFormat(standardFormatWithSampleRate: 22050, channels: 1)!
  private let micFormat = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
  private var converter: AVAudioConverter?
  private var monoIn: AVAudioFormat?
  private let queue = DispatchQueue(label: "voice")

  /// An utterance: 16 kHz mono samples, and the same as a PCM16 WAV.
  var onUtterance: (([Float], Data) -> Void)?
  var onLevel: ((Float, Bool) -> Void)?
  /// The person started talking while the host was speaking.
  var onBargeIn: (() -> Void)?
  /// The person seems to be talking while muted (ADR-092).
  var onMutedTalk: (() -> Void)?
  var onSpeechDone: ((String) -> Void)?
  /// Always listening (ADR-071): the person started talking (with the moments just before it),
  /// each frame of it as it comes, and speech that ended up not being a turn (a blip, a cut).
  /// The app recognizes it while it's said, so the words show live and are ready sooner.
  var onSpeechStart: (([Float]) -> Void)?
  var onSpeechFrame: (([Float]) -> Void)?
  var onSpeechDropped: (() -> Void)?

  var mode = "always"  // or "push-to-talk"
  /// The meeting's presence ("thinking", "speaking", "listening"). Mirrors the service.
  var presence = "thinking"
  private(set) var running = false
  /// Muted by the person: nothing captured or sent, and the meter reads zero. Muting drops
  /// anything already buffered (say, mid push-to-talk).
  var muted = false {
    didSet {
      if muted {
        queue.async {
          if self.inSpeech { self.dropped() }
          self.holding = false
          self.reset()
        }
      }
    }
  }
  /// In a meeting, utterances go to the service; on the pre-join screen only the level shows.
  var inMeeting = false
  /// A decision or confirmation card is waiting for an answer, so a short reply ("yes", "B")
  /// is a turn, not a blip (Codex 17). Set on the main queue.
  var questionPending = false
  /// Claude's last line asked the person something and the floor is open for the answer, so a
  /// short reply ("yes", "hello") is a turn too (ADR-102: the owner's two short replies after
  /// the welcome, 256 and 128 ms voiced, were dropped as blips). Set on the main queue from the
  /// service's `presence` event.
  var answerWanted = false
  /// Chosen devices, by UID ('' = system default). Saved between launches.
  var inputUID: String {
    get { UserDefaults.standard.string(forKey: "inputDevice") ?? "" }
    set { UserDefaults.standard.set(newValue, forKey: "inputDevice") }
  }
  /// The speaking voice ('' = the best one installed).
  var voiceId: String {
    get { UserDefaults.standard.string(forKey: "ttsVoice") ?? "" }
    set { UserDefaults.standard.set(newValue, forKey: "ttsVoice") }
  }
  var outputUID: String {
    get { UserDefaults.standard.string(forKey: "outputDevice") ?? "" }
    set { UserDefaults.standard.set(newValue, forKey: "outputDevice") }
  }
  /// The chosen devices' names, so the window can say which one isn't connected when it's gone.
  var inputName: String {
    get { UserDefaults.standard.string(forKey: "inputDeviceName") ?? "" }
    set { UserDefaults.standard.set(newValue, forKey: "inputDeviceName") }
  }
  var outputName: String {
    get { UserDefaults.standard.string(forKey: "outputDeviceName") ?? "" }
    set { UserDefaults.standard.set(newValue, forKey: "outputDeviceName") }
  }

  // Detector state (all on `queue`).
  private var frame: [Float] = []
  private var preroll: [[Float]] = []
  private var speech: [[Float]] = []
  private var inSpeech = false
  private var loud = 0
  private var silentMs = 0.0
  private var voicedMs = 0.0
  private var floor: Float = 0.004
  private var holding = false
  private var speakingId: String?

  private let FRAME = 1024
  private let PREROLL = 5
  private let END_SILENCE_MS = 900.0
  private let MIN_SPEECH_MS = 350.0
  /// While a question card waits: three loud frames, the onset and one more. "Yes", "No", "A"
  /// and "B" said at a normal level count about 250-320 ms (measured on spoken samples, Codex 17).
  private let MIN_ANSWER_MS = 190.0
  private let MAX_SPEECH_MS = 30_000.0

  override init() {
    super.init()
    synth.delegate = self
    observeConfiguration()
  }

  /// English voices, best first: Premium and Enhanced voices sound far more natural than the
  /// compact ones macOS ships with (they're a free download in System Settings).
  static func voices() -> [AVSpeechSynthesisVoice] {
    let rank: (AVSpeechSynthesisVoice) -> Int = { v in
      (v.quality == .premium ? 0 : v.quality == .enhanced ? 1 : 2) * 10
        + (v.language == "en-US" ? 0 : 1)
    }
    return AVSpeechSynthesisVoice.speechVoices()
      .filter { $0.language.hasPrefix("en") && !$0.identifier.contains("eloquence")
        && !$0.identifier.contains("speech.synthesis.voice") }
      .sorted { (rank($0), $0.name) < (rank($1), $1.name) }
  }

  static func voice(id: String) -> AVSpeechSynthesisVoice? {
    if !id.isEmpty, let v = AVSpeechSynthesisVoice(identifier: id) { return v }
    return voices().first ?? AVSpeechSynthesisVoice(language: "en-US")
  }

  /// Runs AVAudioEngine work that may raise an Objective-C exception (which Swift can't catch
  /// and which would end the app), turning both kinds of failure into a Swift error.
  static func guarded(_ body: () throws -> Void) throws {
    var thrown: Error?
    var objcError: NSError?
    let ok = ILCatch({
      do { try body() } catch { thrown = error }
    }, &objcError)
    if let e = thrown ?? (ok ? nil : objcError) { throw e }
  }

  /// True when this Intel build runs translated on Apple Silicon.
  static let translated: Bool = {
    var v: Int32 = 0
    var size = MemoryLayout<Int32>.size
    return sysctlbyname("sysctl.proc_translated", &v, &size, nil, 0) == 0 && v == 1
  }()

  static func requestAccess(_ done: @escaping (Bool) -> Void) {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: done(true)
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .audio) { ok in DispatchQueue.main.async { done(ok) } }
    default: done(false)
    }
  }

  private var outputReady = false
  /// Whether the mic runs through Apple's voice processing. Off when the devices don't support
  /// it (seen with a USB webcam mic at 16 kHz and the Mac mini's 48 kHz speakers: error -10875).
  /// Then the mic pauses while the host speaks, like the Electron app.
  private(set) var echoCancellation = false
  /// "apple" (voice processing), "speex" (software, ADR-014) or "none".
  private(set) var echoMode = "none"
  /// Listening while the host speaks, so you can interrupt. On unless INLOOP_BARGE_IN=off.
  let bargeIn = ProcessInfo.processInfo.environment["INLOOP_BARGE_IN"] != "off"
  private var aec: EchoCanceller?
  private var referenceTap = false
  private var refConverter: AVAudioConverter?
  private var refMono: AVAudioFormat?
  /// What the window shows: "off", "on", "denied" or "error: …".
  var onStatus: (([String: Any]) -> Void)?

  /// Whether the last start could point the engine at the chosen devices. A device that's
  /// connected but refuses leaves the engine on the system default; the window is told, rather
  /// than shown a choice that isn't in use (Codex 15).
  private(set) var inputRouteFailed = false
  private(set) var outputRouteFailed = false

  private func applyDevices() {
    inputRouteFailed = false
    if !inputUID.isEmpty, let d = Devices.find(uid: inputUID, input: true),
      let unit = engine.inputNode.audioUnit, !Devices.use(d.id, on: unit)
    {
      Log.write("[voice] couldn't select input \(d.name)")
      inputRouteFailed = true
    }
    applyOutputOnly()
  }

  /// Restarts audio on newly chosen devices. False when the mic was running and couldn't start
  /// again.
  @discardableResult
  func restart() -> Bool {
    let wasRunning = running
    stopSpeaking()
    stop()
    rebuild()
    guard wasRunning else { return true }
    do {
      try start()
      return true
    } catch {
      Log.write("[voice] restart failed: \(error)")
      status(mic: "error")
      return false
    }
  }

  /// Speakers only: the host can talk even with no microphone (permission denied, or a test).
  func startOutput() throws {
    if !outputReady {
      if !running { applyOutputOnly() }
      engine.attach(player)
      engine.connect(player, to: engine.mainMixerNode, format: playFormat)
      engine.attach(cuePlayer)
      engine.connect(cuePlayer, to: engine.mainMixerNode, format: cueFormat)
      outputReady = true
    }
    if !engine.isRunning {
      engine.prepare()
      try engine.start()
    }
  }

  private func applyOutputOnly() {
    outputRouteFailed = false
    if !outputUID.isEmpty, let d = Devices.find(uid: outputUID, input: false),
      let unit = engine.outputNode.audioUnit, !Devices.use(d.id, on: unit)
    {
      Log.write("[voice] couldn't select output \(d.name)")
      outputRouteFailed = true
    }
  }

  /// A fresh engine, after a failed voice-processing start left the old one unusable.
  private func rebuild() {
    engine.stop()
    if let o = configObserver { NotificationCenter.default.removeObserver(o) }
    engine = AVAudioEngine()
    player = AVAudioPlayerNode()
    cuePlayer = AVAudioPlayerNode()
    outputReady = false
    observeConfiguration()
  }

  private var configObserver: NSObjectProtocol?

  /// A device plugged in or out, or its format changed: the engine stops itself. Rebuild and
  /// carry on with whatever was running (rather than sitting silent with `running` still true).
  private func observeConfiguration() {
    configObserver = NotificationCenter.default.addObserver(
      forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
    ) { [weak self] _ in
      guard let self else { return }
      Log.write("[voice] audio configuration changed; restarting")
      self.restart()
    }
  }

  /// The microphone, with voice processing when the hardware allows it. Speech plays through
  /// the same engine, which is what lets the echo canceller subtract it.
  func start() throws {
    guard !running else { return }
    do {
      // Under Rosetta (an Intel build on Apple Silicon) voice processing raises rather than
      // failing politely, so it isn't tried there.
      if Self.translated {
        throw NSError(domain: "InLoop", code: 3, userInfo: [NSLocalizedDescriptionKey: "running under Rosetta"])
      }
      try Self.guarded { try startInput(voiceProcessing: true) }
      echoCancellation = true
      echoMode = "apple"
    } catch {
      Log.write("[voice] voice processing unavailable (\(error)); using the plain mic")
      rebuild()
      try Self.guarded { try startInput(voiceProcessing: false) }
      // Software echo cancellation instead (ADR-014), unless turned off for comparison.
      // Opt-in: on the hardware tested it removed under 2 dB of echo (ADR-014).
      if ProcessInfo.processInfo.environment["INLOOP_AEC"] == "speex" {
        aec = EchoCanceller()
        installReferenceTap()
        echoMode = "speex"
      } else {
        echoMode = "none"
      }
      echoCancellation = aec != nil
    }
    running = true
    Log.write("[voice] mic started, echo cancellation \(echoMode), mode \(mode)")
    status(mic: "on")
  }

  private func startInput(voiceProcessing: Bool) throws {
    Log.write("[voice] starting input (voice processing \(voiceProcessing))")
    // The host often starts talking as the meeting opens, just before the mic is up. Stopping
    // the engine to add the mic cuts that speech off, so it starts again once the engine is back.
    let resume = speakingId != nil ? playing : nil
    if engine.isRunning { engine.stop() }
    let input = engine.inputNode
    if voiceProcessing { try input.setVoiceProcessingEnabled(true) }
    applyDevices()
    let inFormat = input.outputFormat(forBus: 0)
    Log.write("[voice] input format \(inFormat)")
    guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else {
      throw NSError(domain: "InLoop", code: 1, userInfo: [NSLocalizedDescriptionKey: "no input device"])
    }
    // Voice processing can report several channels; the first carries the processed voice.
    monoIn = AVAudioFormat(
      commonFormat: .pcmFormatFloat32, sampleRate: inFormat.sampleRate, channels: 1,
      interleaved: false)
    converter = monoIn.flatMap { AVAudioConverter(from: $0, to: micFormat) }
    input.removeTap(onBus: 0)
    input.installTap(onBus: 0, bufferSize: 2048, format: inFormat) { [weak self] buf, _ in
      self?.captured(buf)
    }
    Log.write("[voice] tap installed; starting engine")
    do {
      try startOutput()
    } catch {
      input.removeTap(onBus: 0)
      throw error
    }
    Log.write("[voice] input \(inFormat.sampleRate) Hz, \(inFormat.channelCount) ch, voice processing \(voiceProcessing)")
    if let resume, speakingId != nil {
      Log.write("[voice] replaying speech the mic start cut off")
      schedule(resume, gen: speechGen)
    }
  }

  func status(mic: String) {
    let s: [String: Any] = [
      "type": "audio", "mic": mic, "echoCancellation": echoCancellation, "echoMode": echoMode,
      "bargeIn": bargeIn,
      "input": inputInUse, "output": outputInUse,
    ]
    DispatchQueue.main.async { self.onStatus?(s) }
  }

  /// The devices actually in use, by name: the chosen one when it's connected and the engine took
  /// it, otherwise the system default (Codex 15).
  var inputInUse: String {
    (inputRouteFailed ? nil : Devices.find(uid: inputUID, input: true)?.name) ?? Self.deviceName(input: true)
  }
  var outputInUse: String {
    (outputRouteFailed ? nil : Devices.find(uid: outputUID, input: false)?.name) ?? Self.deviceName(input: false)
  }

  /// The default input or output device's name, for "Using C920 / Mac mini Speakers".
  static func deviceName(input: Bool) -> String {
    var addr = AudioObjectPropertyAddress(
      mSelector: input ? kAudioHardwarePropertyDefaultInputDevice : kAudioHardwarePropertyDefaultOutputDevice,
      mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var id = AudioObjectID(0)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &id) == noErr
    else { return "" }
    var nameAddr = AudioObjectPropertyAddress(
      mSelector: kAudioObjectPropertyName, mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain)
    var name: Unmanaged<CFString>?
    size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(id, &nameAddr, 0, nil, &size, &name) == noErr else { return "" }
    return (name?.takeRetainedValue() as String?) ?? ""
  }

  /// What the engine plays, as it's rendered, is the echo canceller's reference.
  private func installReferenceTap() {
    let mixer = engine.mainMixerNode
    let fmt = mixer.outputFormat(forBus: 0)
    guard fmt.sampleRate > 0 else { return }
    refMono = AVAudioFormat(
      commonFormat: .pcmFormatFloat32, sampleRate: fmt.sampleRate, channels: 1, interleaved: false)
    refConverter = refMono.flatMap { AVAudioConverter(from: $0, to: micFormat) }
    mixer.installTap(onBus: 0, bufferSize: 1024, format: fmt) { [weak self] buf, _ in
      guard let self, let ch = buf.floatChannelData, let refMono = self.refMono,
        let conv = self.refConverter,
        let mono = AVAudioPCMBuffer(pcmFormat: refMono, frameCapacity: buf.frameLength),
        let dst = mono.floatChannelData
      else { return }
      mono.frameLength = buf.frameLength
      dst[0].update(from: ch[0], count: Int(buf.frameLength))
      guard let out = Self.convert(mono, with: conv, to: self.micFormat), let d = out.floatChannelData
      else { return }
      let samples = Array(UnsafeBufferPointer(start: d[0], count: Int(out.frameLength)))
      self.queue.async {
        self.aec?.playback(samples)
        self.noteReference(samples)
      }
    }
    referenceTap = true
  }

  func stop() {
    if running { engine.inputNode.removeTap(onBus: 0) }
    if referenceTap {
      engine.mainMixerNode.removeTap(onBus: 0)
      referenceTap = false
    }
    queue.async { self.aec = nil }
    echoMode = "none"
    player.stop()
    cuePlayer.stop()
    engine.stop()
    running = false
  }

  func hold(_ down: Bool) {
    Log.write("[voice] hold \(down) (mode \(mode))")
    // Holding to talk claims the floor at once: Claude stops, as when you speak over it (Codex 17).
    if down, mode == "push-to-talk", isSpeaking, !muted { onBargeIn?() }
    queue.async {
      guard self.mode == "push-to-talk" else { return }
      if down, !self.holding {
        self.holding = true
        self.speech = self.preroll
      } else if !down, self.holding {
        self.holding = false
        self.flush()
      }
    }
  }

  // ── speaking ─────────────────────────────────────────────────────────────────────────────

  func speak(id: String, text: String, voiceOverride: String? = nil) {
    Log.write("[voice] speak \(id): \(text.count) characters")
    stopSpeaking()
    // Every callback below checks its generation: a stopped utterance's late callbacks (buffers
    // played out by player.stop(), the synthesizer finishing) must not touch the next one.
    speechGen += 1
    let gen = speechGen
    speakingId = id
    pendingBuffers = 0
    synthesized = false
    do { try startOutput() } catch {
      Log.write("[voice] can't play speech: \(error)")
      speakingId = nil
      onSpeechDone?(id)
      return
    }
    player.play()
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = Self.voice(id: voiceOverride ?? voiceId)
    currentUtterance = utterance
    var toPlay: AVAudioConverter?
    synth.write(utterance) { [weak self] buffer in
      guard let self, let pcm = buffer as? AVAudioPCMBuffer, pcm.frameLength > 0 else { return }
      let out: AVAudioPCMBuffer?
      if pcm.format == self.playFormat {
        out = pcm
      } else {
        if toPlay == nil { toPlay = AVAudioConverter(from: pcm.format, to: self.playFormat) }
        out = toPlay.flatMap { Self.convert(pcm, with: $0, to: self.playFormat) }
      }
      guard let out else { return }
      DispatchQueue.main.async {
        guard self.speechGen == gen else { return }
        self.pendingBuffers += 1
        self.player.scheduleBuffer(out, completionCallbackType: .dataPlayedBack) { _ in
          DispatchQueue.main.async {
            guard self.speechGen == gen else { return }
            self.pendingBuffers -= 1
            self.finishIfDone(gen)
          }
        }
      }
    }
  }

  /// Plays natural-voice audio made by the service (ADR-018): 16-bit mono PCM at `rate`.
  /// It goes through the same player node as system speech, so echo gating and interrupting
  /// work the same way, and `onSpeechDone` fires when it has played (or was stopped).
  func play(id: String, pcm: Data, rate: Double) {
    Log.write("[voice] play \(id): \(String(format: "%.1f", Double(pcm.count / 2) / rate)) s of natural voice")
    // Natural speech arrives a sentence at a time. If the person started talking in the gap
    // between two sentences, that's an interruption: don't talk over them (Codex review).
    if inSpeech && bargeIn && !muted {
      Log.write("[voice] barge-in between sentences; not playing \(id)")
      onSpeechDone?(id)
      onBargeIn?()
      return
    }
    stopSpeaking()
    speechGen += 1
    let gen = speechGen
    speakingId = id
    pendingBuffers = 0
    synthesized = true
    do { try startOutput() } catch {
      Log.write("[voice] can't play audio: \(error)")
      speakingId = nil
      onSpeechDone?(id)
      return
    }
    let count = pcm.count / 2
    // A little silence at the end, so the resampler's last samples make it out.
    let pad = Int(rate * 0.06)
    guard count > 0,
      let src = AVAudioFormat(
        commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false),
      let buf = AVAudioPCMBuffer(pcmFormat: src, frameCapacity: AVAudioFrameCount(count + pad)),
      let conv = AVAudioConverter(from: src, to: playFormat)
    else {
      speakingId = nil
      onSpeechDone?(id)
      return
    }
    buf.frameLength = AVAudioFrameCount(count + pad)
    pcm.withUnsafeBytes { raw in
      let ints = raw.bindMemory(to: Int16.self)
      let out = buf.floatChannelData![0]
      for i in 0..<count { out[i] = Float(Int16(littleEndian: ints[i])) / 32768 }
      for i in count..<(count + pad) { out[i] = 0 }
    }
    guard let out = Self.convert(buf, with: conv, to: playFormat) else {
      speakingId = nil
      onSpeechDone?(id)
      return
    }
    schedule(out, gen: gen)
  }

  /// Natural speech now playing, kept so it can start over if the engine restarts under it.
  private var playing: AVAudioPCMBuffer?
  private var bufferToken = 0

  private func schedule(_ out: AVAudioPCMBuffer, gen: Int) {
    bufferToken += 1
    let token = bufferToken
    playing = out
    player.play()
    pendingBuffers = 1
    player.scheduleBuffer(out, completionCallbackType: .dataPlayedBack) { _ in
      DispatchQueue.main.async {
        // A restart reschedules the same speech; the cut-off copy's callback doesn't count.
        guard self.speechGen == gen, self.bufferToken == token else { return }
        self.playing = nil
        self.pendingBuffers -= 1
        self.finishIfDone(gen)
      }
    }
  }

  /// Done when the synthesizer has produced everything and all of it has played.
  private func finishIfDone(_ gen: Int) {
    guard speechGen == gen, let id = speakingId, synthesized, pendingBuffers <= 0 else { return }
    Log.write("[voice] speech \(id) finished playing")
    speakingId = nil
    onSpeechDone?(id)
  }

  private var speechGen = 0
  private var currentUtterance: AVSpeechUtterance?
  private var pendingBuffers = 0
  private var synthesized = false

  func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
    DispatchQueue.main.async {
      guard u === self.currentUtterance else { return }
      self.synthesized = true
      self.finishIfDone(self.speechGen)
    }
  }

  func stopSpeaking() {
    guard let id = speakingId else { return }
    speechGen += 1
    speakingId = nil
    playing = nil
    currentUtterance = nil
    synth.stopSpeaking(at: .immediate)
    player.stop()
    onSpeechDone?(id)
  }

  var isSpeaking: Bool { speakingId != nil }

  // ── the call's sounds (ADR-075) ──────────────────────────────────────────────────────────

  /// After a sound ends, how long its last echo may still be in the room (and in the echo
  /// canceller's pipeline) before what the mic hears is only the person again.
  static let cueTail = 0.25
  /// The detector's guard: while a sound is loud (until it has faded 20 dB, plus two frames for
  /// the speakers' latency), nothing new counts as the person starting to talk; speech already
  /// under way carries on. Only the loud part, so a quick "yes" to the card that just landed
  /// still counts once the sound fades (Codex review). On unless INLOOP_CUE_GUARD=off, which is
  /// only for measuring what the guard prevents.
  let cueGuard = ProcessInfo.processInfo.environment["INLOOP_CUE_GUARD"] != "off"
  /// Tests (INLOOP_FAKE_MIC): each sound also goes into the detector as if the mic heard it from
  /// the speakers at this gain, with no echo cancellation at all. The worst case, on purpose.
  private let fakeCueEcho = ProcessInfo.processInfo.environment["INLOOP_FAKE_CUE_ECHO"].flatMap(Float.init)
  // On `queue`: the sound being guarded, its frames left (a fake mic's frames arrive all at
  // once, so frames count, not only the clock), and the loudest the mic heard during it.
  private var cueName = ""
  private var cueFramesLeft = 0
  /// Of those, how many more the guard holds (the sound's loud part).
  private var cueGuardLeft = 0
  private var cueUntil = Date.distantPast
  private var cueLoudest: Float = 0
  private var cueStarted = false
  /// How many times speech started while a sound or its tail played (for INLOOP_CUE_TEST).
  private var cueStarts = 0
  func speechStartsDuringSounds(_ done: @escaping (Int) -> Void) {
    queue.async { let n = self.cueStarts; DispatchQueue.main.async { done(n) } }
  }

  /// Plays one of the call's sounds through the meeting's own audio engine.
  func playCue(_ cue: CallCue) {
    let samples = CallSound.samples(cue)
    do { try startOutput() } catch {
      Log.write("[voice] can't play the \(cue.rawValue) sound: \(error)")
      return
    }
    guard let buf = AVAudioPCMBuffer(pcmFormat: cueFormat, frameCapacity: AVAudioFrameCount(samples.count)),
      let out = buf.floatChannelData
    else { return }
    buf.frameLength = AVAudioFrameCount(samples.count)
    samples.withUnsafeBufferPointer { out[0].update(from: $0.baseAddress!, count: samples.count) }
    let hold = CallSound.duration(cue) + Self.cueTail
    let frames = Int((hold * 16000 / Double(FRAME)).rounded(.up))
    let guarded = Self.loudFrames(cue, frame: FRAME) + 2
    queue.async {
      self.endCue()
      self.cueName = cue.rawValue
      self.cueFramesLeft = frames
      self.cueGuardLeft = guarded
      self.cueUntil = Date().addingTimeInterval(hold)
      self.cueLoudest = 0
      self.cueStarted = false
    }
    cuePlayer.scheduleBuffer(buf, at: nil, options: .interrupts)
    cuePlayer.play()
    Log.write("[voice] sound \(cue.rawValue) (\(Int(hold * 1000)) ms with its tail, guard \(cueGuard ? "on for \(guarded * FRAME * 1000 / 16000) ms" : "off"))")
    // A second of quiet after it, as a room would have, so each sound is judged on its own.
    if let gain = fakeCueEcho { feedFake(Self.cueAtMic(cue, gain: gain) + [Float](repeating: 0, count: 16000)) }
  }

  /// How many of the detector's frames a sound takes to fade 20 dB below its loudest frame.
  static func loudFrames(_ cue: CallCue, frame: Int) -> Int {
    let s = cueAtMic(cue)
    let rms = stride(from: 0, to: s.count, by: frame).map { i -> Float in
      let w = s[i..<min(i + frame, s.count)]
      return sqrt(w.reduce(0) { $0 + $1 * $1 } / Float(w.count))
    }
    let peak = rms.max() ?? 0
    return (rms.lastIndex { $0 >= peak * 0.1 } ?? -1) + 1
  }

  /// A sound at the mic's 16 kHz, scaled by `gain`: what the speakers would put there.
  static func cueAtMic(_ cue: CallCue, gain: Float = 1) -> [Float] {
    let samples = CallSound.samples(cue)
    let n = Int(Double(samples.count) * 16000 / CallSound.rate)
    return (0..<n).map { i -> Float in
      let x = Double(i) * CallSound.rate / 16000
      let a = Int(x)
      let b = min(a + 1, samples.count - 1)
      return (samples[a] + (samples[b] - samples[a]) * Float(x - Double(a))) * gain
    }
  }

  /// A sound's guard ran out (or another sound took over): what the mic heard during it, logged
  /// for the measurement (ADR-075).
  private func endCue() {
    guard !cueName.isEmpty else { return }
    let threshold = max(0.012, floor * 3)
    Log.write("[voice] sound \(cueName) done: loudest at the mic \(String(format: "%.4f", cueLoudest)) rms (speech starts above \(String(format: "%.3f", threshold))), speech started during it: \(cueStarted ? "yes" : "no")")
    cueName = ""
    cueFramesLeft = 0
    cueGuardLeft = 0
  }

  // ── listening ────────────────────────────────────────────────────────────────────────────

  private var statFrames = 0
  private var statPeak: Float = 0
  private var statAt = Date()

  private func captured(_ buf: AVAudioPCMBuffer) {
    guard let ch = buf.floatChannelData, let monoIn, let converter else { return }
    for i in 0..<Int(buf.frameLength) { statPeak = max(statPeak, abs(ch[0][i])) }
    statFrames += Int(buf.frameLength)
    if Date().timeIntervalSince(statAt) >= 2 {
      Log.write("[voice] mic: \(statFrames) samples in 2s, peak \(String(format: "%.4f", statPeak)), presence \(presence), speaking \(isSpeaking), mode \(mode)")
      statFrames = 0
      statPeak = 0
      statAt = Date()
    }
    guard let mono = AVAudioPCMBuffer(pcmFormat: monoIn, frameCapacity: buf.frameLength),
      let dst = mono.floatChannelData
    else { return }
    mono.frameLength = buf.frameLength
    dst[0].update(from: ch[0], count: Int(buf.frameLength))
    guard let out = Self.convert(mono, with: converter, to: micFormat),
      let data = out.floatChannelData
    else { return }
    let samples = Array(UnsafeBufferPointer(start: data[0], count: Int(out.frameLength)))
    queue.async { self.feed(samples) }
  }

  /// Test path (INLOOP_FAKE_MIC): 16 kHz mono samples straight into the detector.
  func feedFake(_ samples: [Float]) {
    queue.async { self.feed(samples) }
  }

  func resetEchoStats() {
    queue.async {
      self.echoStats = (0, 0, 0, 0)
      self.recRaw = []
      self.recRef = []
      self.recClean = []
      self.recording = true
    }
  }

  func saveRecordings(to dir: URL, _ done: @escaping () -> Void) {
    queue.async {
      self.recording = false
      try? Self.wav(self.recRaw).write(to: dir.appendingPathComponent("aec-raw.wav"))
      try? Self.wav(self.recRef).write(to: dir.appendingPathComponent("aec-ref.wav"))
      try? Self.wav(self.recClean).write(to: dir.appendingPathComponent("aec-clean.wav"))
      done()
    }
  }

  /// Echo return loss enhancement: how much quieter the host's voice is after cancellation.
  func echoReport(_ done: @escaping (String) -> Void) {
    queue.async {
      let s = self.echoStats
      let erle = s.clean > 0 ? 10 * log10(s.raw / s.clean) : 0
      done(String(format: "mode %@, %d chunks while speaking, ERLE %.1f dB, %d chunks still loud enough to sound like speech", self.echoMode, s.frames, erle, s.loud))
    }
  }

  /// Echo statistics while the host speaks, for the INLOOP_AEC_TEST measurement.
  private(set) var echoStats = (raw: 0.0, clean: 0.0, frames: 0, loud: 0)

  /// INLOOP_AEC_TEST recordings: raw mic, the reference, and the cleaned mic (16 kHz mono).
  var recording = false
  private(set) var recRaw: [Float] = []
  private(set) var recRef: [Float] = []
  private(set) var recClean: [Float] = []

  func noteReference(_ samples: [Float]) {
    if recording { recRef.append(contentsOf: samples) }
  }

  private func feed(_ raw: [Float]) {
    let samples = aec?.capture(raw) ?? raw
    if recording {
      recRaw.append(contentsOf: raw)
      recClean.append(contentsOf: samples)
    }
    if DispatchQueue.main.sync(execute: { self.isSpeaking }), aec != nil || echoMode == "none" {
      echoStats.raw += raw.reduce(0) { $0 + Double($1 * $1) }
      echoStats.clean += samples.reduce(0) { $0 + Double($1 * $1) }
      echoStats.frames += 1
      let rms = sqrt(samples.reduce(0) { $0 + $1 * $1 } / Float(max(samples.count, 1)))
      if rms > 0.03 { echoStats.loud += 1 }
    }
    frame.append(contentsOf: samples)
    while frame.count >= FRAME {
      let f = Array(frame.prefix(FRAME))
      frame.removeFirst(FRAME)
      process(f)
    }
  }

  /// How loud the host's own voice is at the mic while it speaks (no echo cancellation).
  private var echoFloor: Float = 0

  /// Talking while muted (ADR-092): loud frames in a row, decaying in pauses. Nothing is kept or
  /// sent; only the moment is, so the window can have Claude say "You're muted" beside the mic.
  private var mutedLoud = 0
  private var mutedTalkAt = Date.distantPast

  private func noteMutedTalk(_ rms: Float, hostSpeaking: Bool) {
    // The host's own voice from the speakers isn't you; and only in a meeting.
    guard !hostSpeaking, DispatchQueue.main.sync(execute: { self.inMeeting }) else {
      mutedLoud = 0
      return
    }
    mutedLoud = rms > max(0.02, floor * 4) ? mutedLoud + 1 : max(0, mutedLoud - 1)
    // About half a second of voice (8 frames of 64 ms), at most once every 45 seconds.
    guard mutedLoud >= 8, Date().timeIntervalSince(mutedTalkAt) > 45 else { return }
    mutedLoud = 0
    mutedTalkAt = Date()
    DispatchQueue.main.async { self.onMutedTalk?() }
  }

  private func process(_ f: [Float]) {
    let rms = sqrt(f.reduce(0) { $0 + $1 * $1 } / Float(f.count))
    let ms = Double(FRAME) / 16000 * 1000
    let speaking = DispatchQueue.main.sync { (self.isSpeaking, self.presence) }
    // One of the call's sounds is playing, or its echo is still in the room (ADR-075).
    let inCue = cueFramesLeft > 0 && Date() < cueUntil
    let guarding = inCue && cueGuardLeft > 0
    if inCue {
      cueFramesLeft -= 1
      cueGuardLeft -= 1
      cueLoudest = max(cueLoudest, rms)
    } else if !cueName.isEmpty {
      endCue()
    }
    if muted { noteMutedTalk(rms, hostSpeaking: speaking.0) }
    // While the host thinks, nobody has the floor; while it speaks, listen for an interruption.
    if muted || (speaking.1 == "thinking" && !speaking.0) || (speaking.0 && !bargeIn) {
      if inSpeech && mode == "always" { dropped() }
      reset()
      preroll = []
      level(0, false)
      return
    }
    if mode == "push-to-talk" {
      // While the host speaks, the mic mostly hears the host: only holding to talk is you.
      level(holding || !speaking.0 ? rms : 0, holding)
      if holding { speech.append(f) } else { pushPreroll(f) }
      return
    }
    if guarding && cueGuard && !inSpeech {
      // Nothing new starts during a sound: its leftover in the mic isn't the person. The frames
      // still go to the preroll, so someone who starts talking over it loses nothing once it ends.
      pushPreroll(f)
      loud = 0
      level(0, false)
      return
    }
    let threshold: Float
    let needed: Int
    if !speaking.0 {
      threshold = max(0.012, floor * 3)
      needed = 2
    } else if echoCancellation {
      // Echo cancellation leaves some residue of the host's voice, so interrupting takes more.
      threshold = max(0.012, floor * 3) * 2.5
      needed = 4
    } else {
      // No echo cancellation: the mic hears the host. An interruption is a voice clearly louder
      // than that echo, held for about a third of a second (ADR-014).
      threshold = max(0.035, echoFloor * 3.5)
      needed = 5
    }
    let isLoud = rms > threshold
    if !inSpeech {
      // The room's noise floor is learned in silence, the echo's level while the host talks.
      if speaking.0 { echoFloor = echoFloor * 0.9 + rms * 0.1 } else { floor = floor * 0.95 + rms * 0.05 }
      pushPreroll(f)
      loud = isLoud ? loud + 1 : 0
      if loud >= needed {
        inSpeech = true
        silentMs = 0
        speech = preroll
        // The loud frames that started the turn are speech too, so a short "yes" isn't counted
        // short by them (Codex 17). Not for an interruption: those onsets can be the host's echo,
        // and an interruption is meant to be said, not blurted.
        voicedMs = speaking.0 ? 0 : Double(loud) * ms
        let start = speech.flatMap { $0 }
        DispatchQueue.main.async { self.onSpeechStart?(start) }
        // The moment the person starts talking: voice-timing measures the orb turning from here.
        Log.write("[voice] hearing you at rms \(String(format: "%.3f", rms))")
        if inCue {
          cueStarted = true
          cueStarts += 1
        }
        if speaking.0 {
          Log.write("[voice] barge-in at rms \(String(format: "%.3f", rms)) (echo \(String(format: "%.3f", echoFloor)))")
          DispatchQueue.main.async { self.onBargeIn?() }
        }
      }
    } else {
      speech.append(f)
      DispatchQueue.main.async { self.onSpeechFrame?(f) }
      silentMs = isLoud ? 0 : silentMs + ms
      if isLoud { voicedMs += ms }
      if silentMs >= END_SILENCE_MS || Double(speech.count) * ms >= MAX_SPEECH_MS { flush() }
    }
    // One speaker at a time (ADR-071): while the host talks, what the mic hears is mostly the
    // host's own voice from the speakers, so the meter stays still unless you really cut in.
    level(speaking.0 && !inSpeech ? 0 : rms, inSpeech)
  }

  private func dropped() {
    DispatchQueue.main.async { self.onSpeechDropped?() }
  }


  private func level(_ v: Float, _ hearing: Bool) {
    DispatchQueue.main.async { self.onLevel?(v, hearing) }
  }

  private func pushPreroll(_ f: [Float]) {
    preroll.append(f)
    if preroll.count > PREROLL { preroll.removeFirst() }
  }

  private func flush() {
    let frames = speech
    let voiced = voicedMs
    Log.write("[voice] utterance: \(frames.count) frames, \(Int(voiced)) ms voiced, mode \(mode)")
    reset()
    let (sending, answering) = DispatchQueue.main.sync {
      (self.inMeeting && !self.muted, self.questionPending || self.answerWanted)
    }
    // Blips aren't turns, unless a question card is waiting, or Claude just asked something,
    // and this is the short answer it asked for. Push-to-talk is deliberate, so it always sends.
    if voiced < (answering ? MIN_ANSWER_MS : MIN_SPEECH_MS) && mode == "always" { return dropped() }
    guard !frames.isEmpty, sending else { return dropped() }
    let samples = frames.flatMap { $0 }
    let wav = Self.wav(samples)
    DispatchQueue.main.async { self.onUtterance?(samples, wav) }
  }

  private func reset() {
    voicedMs = 0
    inSpeech = false
    speech = []
    loud = 0
    silentMs = 0
  }

  // ── helpers ──────────────────────────────────────────────────────────────────────────────

  static func convert(_ buf: AVAudioPCMBuffer, with c: AVAudioConverter, to format: AVAudioFormat)
    -> AVAudioPCMBuffer?
  {
    let ratio = format.sampleRate / buf.format.sampleRate
    let cap = AVAudioFrameCount(Double(buf.frameLength) * ratio) + 32
    guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: cap) else { return nil }
    var fed = false
    var err: NSError?
    c.convert(to: out, error: &err) { _, status in
      if fed {
        status.pointee = .noDataNow
        return nil
      }
      fed = true
      status.pointee = .haveData
      return buf
    }
    return err == nil ? out : nil
  }

  static func wav(_ samples: [Float]) -> Data {
    var d = Data()
    func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
    func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
    let n = UInt32(samples.count)
    d.append(contentsOf: Array("RIFF".utf8)); u32(36 + n * 2)
    d.append(contentsOf: Array("WAVEfmt ".utf8)); u32(16); u16(1); u16(1)
    u32(16000); u32(32000); u16(2); u16(16)
    d.append(contentsOf: Array("data".utf8)); u32(n * 2)
    for s in samples {
      u16(UInt16(bitPattern: Int16(max(-1, min(1, s)) * 32767)))
    }
    return d
  }

  /// Reads a WAV (any format AVAudioFile reads) as 16 kHz mono floats.
  static func loadSamples(_ url: URL) -> [Float]? {
    guard let file = try? AVAudioFile(forReading: url),
      let src = AVAudioPCMBuffer(
        pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
      (try? file.read(into: src)) != nil
    else { return nil }
    let target = AVAudioFormat(
      commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
    guard let c = AVAudioConverter(from: src.format, to: target),
      let out = convert(src, with: c, to: target), let ch = out.floatChannelData
    else { return nil }
    return Array(UnsafeBufferPointer(start: ch[0], count: Int(out.frameLength)))
  }
}
