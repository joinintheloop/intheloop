import AVFoundation
import AppKit
import SwiftUI
import UserNotifications
import WebKit

/// The SwiftUI shell spike (ADR-013). The window is the same React app as the Electron build,
/// in a WKWebView; everything around it is native: the menu bar item, notifications with
/// actions, the inloop:// URL scheme, closing the window without stopping the build, and
/// meeting audio through AVAudioEngine with echo cancellation.
@main
struct InLoopApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) var delegate
  @ObservedObject var model = AppModel.shared
  @Environment(\.openWindow) var openWindow

  var body: some Scene {
    Window("In the Loop", id: "main") {
      MainWindow(web: model.web.view)
    }
    .windowStyle(.hiddenTitleBar)
    .defaultSize(width: 1440, height: 900)
    .commands {
      // A one-window app's menu bar. Closing the window leaves the app, and the build, running
      // in the menu bar. SwiftUI shows no File menu for a lone Window scene, and adds its own
      // Close and Close All once there is one; AppDelegate tidies those away. The defaults the
      // app can't honour go: a hidden Toggle Sidebar (⌥⌘S) and a Help item that only says help
      // isn't available.
      CommandGroup(replacing: .newItem) {
        Button("Close Window") { NSApp.keyWindow?.performClose(nil) }
          .keyboardShortcut("w")
      }
      CommandGroup(replacing: .sidebar) {}
      CommandGroup(replacing: .help) {}
    }

    MenuBarExtra("In the Loop", systemImage: model.status.symbol) {
      Text(model.status.label)
      Divider()
      Button("Open In the Loop") {
        openWindow(id: "main")
        NSApp.activate()
      }
      .keyboardShortcut("o")
      Divider()
      Button("Quit In the Loop") { NSApp.terminate(nil) }
        .keyboardShortcut("q")
    }
  }
}

/// The window's content: the web view, edge to edge under the title bar.
struct MainWindow: View {
  let web: WKWebView
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    WebViewHost(view: web)
      .frame(minWidth: 1024, minHeight: 680)
      .ignoresSafeArea()
      .background(Color(red: 0.902, green: 0.914, blue: 0.894))
      // Notifications, links and the Dock icon reopen the window after it's been closed.
      .onAppear { AppModel.shared.openMainWindow = { openWindow(id: "main") } }
  }
}

struct WebViewHost: NSViewRepresentable {
  let view: WKWebView
  func makeNSView(context: Context) -> WKWebView { view }
  func updateNSView(_ nsView: WKWebView, context: Context) {}
}

enum Status: Equatable {
  case starting, idle, meeting, building, ready, failed(String)
  var label: String {
    switch self {
    case .starting: return "Starting…"
    case .idle: return "No meeting right now"
    case .meeting: return "In a meeting"
    case .building: return "Building until your next meeting"
    case .ready: return "Ready for your next meeting"
    case .failed(let m): return "Stopped: \(m)"
    }
  }
  var symbol: String {
    switch self {
    case .meeting: return "waveform.circle.fill"
    case .building: return "hammer.circle"
    case .ready: return "checkmark.circle"
    case .failed: return "exclamationmark.circle"
    default: return "circle.circle"
    }
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  func applicationWillFinishLaunching(_ n: Notification) {
    // One window: no tab bar, and no View menu items for it.
    NSWindow.allowsAutomaticWindowTabbing = false
  }

  func applicationDidFinishLaunching(_ n: Notification) {
    UNUserNotificationCenter.current().delegate = self
    // View → Enter Full Screen is Globe-F since macOS 15; ⌃⌘F, the shortcut people learned
    // before that, still works too.
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
      guard e.modifierFlags.intersection(.deviceIndependentFlagsMask) == [.control, .command],
        e.charactersIgnoringModifiers?.lowercased() == "f",
        let window = NSApp.keyWindow, window.canBecomeMain
      else { return e }
      window.toggleFullScreen(nil)
      return nil
    }
    NotificationCenter.default.addObserver(forName: NSMenu.didAddItemNotification, object: nil, queue: nil) { _ in
      DispatchQueue.main.async { AppDelegate.tidyFileMenu() }
    }
    claimLinks()
    AppModel.shared.start()
  }

  /// Calendar invites carry inloop:// links. Any app that once registered the scheme (the dev
  /// Electron binary did) can be the one macOS opens, which showed a bare Electron window, so
  /// this app makes itself the handler whenever it starts and isn't already.
  private func claimLinks() {
    guard let id = Bundle.main.bundleIdentifier,
      let probe = URL(string: "inloop://session"),
      NSWorkspace.shared.urlForApplication(toOpen: probe).flatMap({ Bundle(url: $0)?.bundleIdentifier }) != id
    else { return }
    let status = LSSetDefaultHandlerForURLScheme("inloop" as CFString, id as CFString)
    Log.write("[links] made this app the inloop:// handler (status \(status))")
  }

  // Closing the window keeps the app (and the build) running in the menu bar.
  func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { false }

  /// SwiftUI puts its own Close and Close All under our Close Window (see the scene's commands),
  /// and puts them back whenever it rebuilds the menu bar, which it does between events (on
  /// activation, say) and as a menu opens. So this runs after every event and whenever an item
  /// is added to a menu; it's a scan of a few items.
  func applicationDidUpdate(_ n: Notification) { Self.tidyFileMenu() }

  static func tidyFileMenu() {
    guard
      let file = NSApp.mainMenu?.items.first(where: {
        $0.submenu?.items.contains { $0.title == "Close Window" } == true
      })?.submenu
    else { return }
    let extra = [#selector(NSWindow.performClose(_:)), Selector(("closeAll:"))]
    guard file.items.contains(where: { $0.action.map(extra.contains) == true }) else { return }
    for item in file.items where item.action.map(extra.contains) == true { file.removeItem(item) }
    if let last = file.items.last, last.isSeparatorItem { file.removeItem(last) }
  }

  // Clicking the Dock icon with the window closed opens it again.
  func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
    if !hasVisibleWindows { AppModel.shared.showWindow() }
    return false
  }

  func applicationWillTerminate(_ n: Notification) {
    // The window's size and place are saved as it moves; once more on the way out, in case
    // the last move hadn't been written yet.
    for w in NSApp.windows where !w.frameAutosaveName.isEmpty && !w.styleMask.contains(.fullScreen) {
      w.saveFrame(usingName: w.frameAutosaveName)
    }
    AppModel.shared.shutdown()
  }

  func application(_ app: NSApplication, open urls: [URL]) {
    for url in urls { AppModel.shared.open(link: url) }
  }

  func userNotificationCenter(
    _ c: UNUserNotificationCenter, willPresent n: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) { done([.banner, .sound]) }

  func userNotificationCenter(
    _ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    if let link = r.notification.request.content.userInfo["link"] as? String,
      let url = URL(string: link)
    {
      AppModel.shared.open(link: url)
    } else {
      AppModel.shared.showWindow()
    }
    done()
  }
}

final class AppModel: ObservableObject {
  static let shared = AppModel()

  @Published var status: Status = .starting
  let repo: URL
  let web: WebShell
  private var service: Service?
  private let voice = Voice()
  private let transcriber = Transcriber()
  private let screenshotter = Screenshotter()
  private var project: String?
  private var pendingLink: Any?
  private var rendererReady = false
  private var debug: DebugHook?
  private var fakeSamples: [Float]?
  /// What the person is pointing at on the stage; sent with their next spoken turn.
  private var pointedTarget: String?

  init() {
    // Dev spike: the repo is found from this source file's location, or INLOOP_REPO.
    let env = ProcessInfo.processInfo.environment
    repo = env["INLOOP_REPO"].map { URL(fileURLWithPath: $0) }
      ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    // The packaged app carries the window's files; dev builds use the repo's build output.
    let bundled = Bundle.main.resourceURL?.appendingPathComponent("renderer")
    web = WebShell(
      renderer: bundled.flatMap { FileManager.default.fileExists(atPath: $0.appendingPathComponent("index.html").path) ? $0 : nil }
        ?? repo.appendingPathComponent("out/renderer"))
  }

  func start() {
    Log.write("--- In the Loop shell starting (repo \(repo.path))")
    startService()
    web.onCall = { [weak self] method, params, reply in self?.call(method, params, reply) }
    voice.onUtterance = { [weak self] samples, wav in
      guard let self else { return }
      let target: Any = self.pointedTarget ?? NSNull()
      let viaService = {
        self.service?.call("meeting:audio", [["base64": wav.base64EncodedString()], target]) { r in
          Log.write("[voice] transcription: \(r)")
          if case .failure(let e) = r {
            let text = self.transcriber.dictationOff
              ? "Claude can't hear you because Dictation is off. Turn it on in System Settings → Keyboard → Dictation, or type instead."
              : "Couldn't transcribe that: \(e.localizedDescription)"
            self.web.send(event: ["type": "note", "text": text])
          }
        }
      }
      // Apple's on-device recognizer when it's allowed; whisper.cpp in the service otherwise.
      if self.transcriber.available {
        self.transcriber.transcribe(samples) { [weak self] r in
          switch r {
          case .success(let text) where !text.isEmpty:
            self?.service?.call("meeting:say", [text, target]) { _ in }
          case .success:
            break
          case .failure(let e) where Transcriber.isDictationOff(e):
            // Siri and Dictation are off: this and later turns go to whisper.cpp instead.
            Log.write("[voice] Dictation is off; using the service's transcription")
            viaService()
          case .failure(let e):
            Log.write("[voice] recognition failed: \(e)")
            self?.web.send(event: ["type": "note", "text": "Couldn't make out that last bit. Say it again, or type it."])
          }
        }
        return
      }
      viaService()
    }
    voice.onLevel = { [weak self] level, hearing in
      self?.web.send(event: ["type": "mic", "level": level, "hearing": hearing])
    }
    voice.onBargeIn = { [weak self] in
      self?.voice.stopSpeaking()
      self?.service?.notify("tts:stop")
    }
    voice.onSpeechDone = { [weak self] id in
      // The pre-join speaker test isn't the meeting's speech.
      if !id.hasPrefix("test-") { self?.service?.notify("tts:done", [id]) }
    }
    voice.onStatus = { [weak self] s in self?.web.send(event: s) }
    // A voice finished downloading in System Settings: offer it right away.
    NotificationCenter.default.addObserver(
      forName: AVSpeechSynthesizer.availableVoicesDidChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in
      self?.web.send(event: ["type": "voices-changed"])
    }
    UNUserNotificationCenter.current().setNotificationCategories([
      UNNotificationCategory(
        identifier: "meeting",
        actions: [UNNotificationAction(identifier: "join", title: "Join", options: [.foreground])],
        intentIdentifiers: []),
      UNNotificationCategory(
        identifier: "build",
        actions: [UNNotificationAction(identifier: "open", title: "Open", options: [.foreground])],
        intentIdentifiers: []),
    ])
    if ProcessInfo.processInfo.environment["INLOOP_AEC_TEST"] != nil { echoTest() }
    // Dev: INLOOP_SHOT_TEST=<loopback url> screenshots it to the log folder, then quits.
    if let u = ProcessInfo.processInfo.environment["INLOOP_SHOT_TEST"].flatMap(URL.init(string:)) {
      screenshotter.take(
        .init(url: u, width: 1280, height: 800, fullPage: true, maxHeight: 6000, selector: nil)
      ) { r in
        let out = Log.url.deletingLastPathComponent().appendingPathComponent("shot-test.png")
        switch r {
        case .success(let png):
          try? png.write(to: out)
          Log.write("[shots] test ok: \(png.count) bytes")
        case .failure(let e):
          Log.write("[shots] test failed: \(e)")
        }
        NSApp.terminate(nil)
      }
    }
    if let dir = ProcessInfo.processInfo.environment["INLOOP_DEBUG_DIR"] {
      debug = DebugHook(dir: URL(fileURLWithPath: dir), web: web)
    }
  }

  private func startService() {
    do {
      let s = try Service(Service.Launch.packaged() ?? Service.Launch.dev(repo: repo))
      service = s
      s.onReady = { [weak self] in self?.status = .idle }
      s.onEvent = { [weak self] e in self?.event(e) }
      s.onShell = { [weak self] m in self?.shell(m) }
      s.onExit = { [weak self, weak s] code in
        // A restart (new account settings) replaces the service; only the current one counts.
        guard let self, self.service === s else { return }
        self.status = .failed("service exited (\(code))")
      }
    } catch {
      status = .failed(error.localizedDescription)
    }
  }

  /// New account settings take effect in a fresh service process (they're in its environment).
  private func restartService() -> Bool {
    if status == .meeting || status == .building { return false }
    let old = service
    service = nil
    old?.stop()
    startService()
    return true
  }

  func shutdown() {
    voice.stop()
    service?.stop()
  }

  /// Set by the window when it first appears; opens it again once it's been closed.
  var openMainWindow: (() -> Void)?

  func showWindow() {
    NSApp.activate()
    let windows = NSApp.windows.filter { $0.canBecomeMain }
    // A closed window may be gone rather than hidden: the scene makes it again, around the same
    // web view, so nothing in the page is lost.
    if windows.isEmpty { openMainWindow?() }
    for w in windows { w.makeKeyAndOrderFront(nil) }
  }

  // ── calls from the window ─────────────────────────────────────────────────────────────────

  private func call(_ method: String, _ params: [Any], _ reply: @escaping (Result<Any, Error>) -> Void) {
    if method.hasPrefix("account:") || method.hasPrefix("media:") || method.hasPrefix("app:")
      || method == "voice:hold"
      || method == "voice:target"
    {
      return local(method, params, reply)
    }
    guard let service else { return reply(.failure(Service.Failure(message: "service not running"))) }
    forward(service, method, params, reply)
  }

  /// Calls the shell answers itself: the account, audio devices and voice.
  private func local(_ method: String, _ params: [Any], _ reply: @escaping (Result<Any, Error>) -> Void) {
    switch method {
    case "app:checks":
      reply(.success(["git": Self.hasDeveloperTools()]))
    case "app:install-tools":
      // Apple's own installer dialog for the command line tools (git comes with them).
      let p = Process()
      p.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
      p.arguments = ["--install"]
      try? p.run()
      reply(.success(NSNull()))
    case "account:status":
      reply(.success(Account.status()))
    case "account:set-key":
      let key = (params.first as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      Account.validate(key) { [weak self] problem in
        guard let self else { return }
        if let problem { return reply(.failure(Service.Failure(message: problem))) }
        do {
          try Account.saveKey(key)
          Account.mode = .apiKey
          _ = self.restartService()
          reply(.success(Account.status()))
        } catch {
          reply(.failure(Service.Failure(message: "Couldn't save the key in the Keychain.")))
        }
      }
      return
    case "account:use-login":
      Account.mode = .login
      _ = restartService()
      reply(.success(Account.status()))
    case "account:forget-key":
      Account.deleteKey()
      Account.mode = .none
      _ = restartService()
      reply(.success(Account.status()))
    case "account:get-key-page":
      NSWorkspace.shared.open(URL(string: "https://console.anthropic.com/settings/keys")!)
      reply(.success(NSNull()))
    case "voice:hold":
      voice.hold(params.first as? Bool ?? false)
    case "voice:target":
      pointedTarget = params.first as? String
    case "media:devices":
      reply(.success(devices()))
    case "media:select":
      let uid = params.count > 1 ? params[1] as? String ?? "" : ""
      if params.first as? String == "output" { voice.outputUID = uid } else { voice.inputUID = uid }
      voice.restart()
      reply(.success(devices()))
    case "media:preview":
      if params.first as? Bool == true {
        voice.inMeeting = false
        voice.presence = "listening"
        // Never pop the system prompt unexplained: the window shows why first, then asks.
        if ProcessInfo.processInfo.environment["INLOOP_FAKE_MIC"] == nil,
          AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined
        {
          reply(.success(["mic": "prompt", "echoCancellation": false]))
          return
        }
        startMic { reply(.success($0)) }
      } else {
        if !voice.inMeeting {
          micRequest += 1
          voice.stop()
        }
        reply(.success(["mic": "off", "echoCancellation": false]))
      }
    case "media:allow-mic":
      voice.inMeeting = false
      voice.presence = "listening"
      startMic { reply(.success($0)) }
    case "media:voices":
      reply(.success(voices()))
    case "media:voice":
      voice.voiceId = params.first as? String ?? ""
      reply(.success(voices()))
    case "media:preview-voice":
      // A sample in one voice, for choosing among them during onboarding.
      let id = params.first as? String ?? ""
      voice.speak(
        id: "test-voice-\(Date().timeIntervalSince1970)",
        text: "Hi, I'm Claude. Since last time, I built your menu page. Want to take a look?",
        voiceOverride: id)
      reply(.success(NSNull()))
    case "media:voice-settings":
      if let url = URL(string: "x-apple.systempreferences:com.apple.preference.universalaccess?SpokenContent") {
        NSWorkspace.shared.open(url)
      }
      reply(.success(NSNull()))
    case "media:test-speaker":
      voice.speak(id: "test-\(Date().timeIntervalSince1970)", text: "Hi. This is how I'll sound in your meetings.")
      reply(.success(NSNull()))
    case "media:muted":
      voice.muted = params.first as? Bool ?? false
      reply(.success(NSNull()))
    case "media:settings":
      let pane = params.first as? String
      // Dictation's switch is in Keyboard settings; the rest are privacy panes.
      let target =
        pane == "dictation"
        ? "x-apple.systempreferences:com.apple.Keyboard-Settings.extension"
        : "x-apple.systempreferences:com.apple.preference.security?\(pane == "camera" ? "Privacy_Camera" : "Privacy_Microphone")"
      if let url = URL(string: target) { NSWorkspace.shared.open(url) }
      reply(.success(NSNull()))
    case "media:check-speech":
      // With whisper.cpp in the service, Claude still hears you while Dictation is off.
      transcriber.check { state in
        guard let service = self.service else {
          return reply(.success(["state": state, "fallback": false]))
        }
        service.call("voice:get", []) { r in
          var whisper = false
          if case .success(let v) = r, let d = v as? [String: Any] { whisper = d["sttReady"] as? Bool ?? false }
          Log.write("[voice] speech check: \(state), whisper fallback \(whisper)")
          reply(.success(["state": state, "fallback": whisper]))
        }
      }
    default:
      reply(.failure(Service.Failure(message: "unknown method \(method)")))
    }
  }

  /// Everything else goes to the service, with a few shell hand-offs on the way.
  private func forward(
    _ service: Service, _ method: String, _ params: [Any],
    _ reply: @escaping (Result<Any, Error>) -> Void
  ) {
    switch method {
    case "link:pending":
      rendererReady = true
      reply(.success(pendingLink ?? NSNull()))
      pendingLink = nil
    case "calendar:add":
      // The service says what to open; opening it is the shell's job.
      service.call("calendar:target", params) { r in
        if case .success(let t as [String: Any]) = r, let v = t["value"] as? String {
          let url = t["kind"] as? String == "url" ? URL(string: v) : URL(fileURLWithPath: v)
          if let url { NSWorkspace.shared.open(url) }
          reply(.success(NSNull()))
        } else if case .failure(let e) = r {
          reply(.failure(e))
        }
      }
    case "meeting:start":
      project = params.first as? String
      service.call(method, params) { [weak self] r in
        if case .success = r { self?.startVoice() }
        reply(r)
      }
    default:
      service.call(method, params) { [weak self] r in
        if method == "voice:get" || method == "voice:set",
          case .success(let v as [String: Any]) = r, let mode = v["listening"] as? String
        {
          self?.voice.mode = mode
        }
        reply(r)
      }
    }
  }

  private func startVoice() {
    voice.inMeeting = true
    voice.presence = "thinking"
    if let fake = ProcessInfo.processInfo.environment["INLOOP_FAKE_MIC"] {
      // Tests: a WAV through the same detector, the first time the floor opens (see `event`).
      voice.stop()
      web.send(event: ["type": "audio", "mic": "on", "echoCancellation": false, "input": "Test recording"])
      fakeSamples = Voice.loadSamples(URL(fileURLWithPath: fake)).map {
        $0 + [Float](repeating: 0, count: 16000 * 2)
      }
      return
    }
    startMic { _ in }
  }

  /// Bumped whenever capture is no longer wanted, so a permission answer that arrives late
  /// doesn't start the mic outside the pre-join screen or a meeting.
  private var micRequest = 0

  /// Starts the mic (asking permission the first time) and reports what happened.
  private func startMic(_ done: @escaping ([String: Any]) -> Void) {
    micRequest += 1
    let request = micRequest
    if ProcessInfo.processInfo.environment["INLOOP_FAKE_MIC"] != nil {
      // Tests don't touch the real mic; the pre-join check reports it as on.
      done(["mic": "on", "echoCancellation": false, "input": "Test recording"])
      return
    }
    Voice.requestAccess { [weak self] ok in
      guard let self else { return }
      guard request == self.micRequest else {
        done(["mic": "off", "echoCancellation": false])
        return
      }
      Log.write("[voice] microphone permission: \(ok ? "granted" : "denied")")
      // Speech recognition is asked right after the microphone, in the same explained moment.
      if ok, Transcriber.permission == "prompt" {
        Transcriber.requestAccess { granted in Log.write("[voice] speech recognition: \(granted)") }
      }
      guard ok else {
        self.voice.status(mic: "denied")
        done(["mic": "denied", "echoCancellation": false])
        return
      }
      do {
        try self.voice.start()
        done([
          "mic": "on", "echoCancellation": self.voice.echoCancellation, "bargeIn": self.voice.bargeIn,
          "input": Devices.find(uid: self.voice.inputUID, input: true)?.name
            ?? Voice.deviceName(input: true),
          "output": Devices.find(uid: self.voice.outputUID, input: false)?.name
            ?? Voice.deviceName(input: false),
        ])
      } catch {
        Log.write("[voice] mic failed to start: \(error)")
        self.voice.status(mic: "error")
        done(["mic": "error", "echoCancellation": false])
      }
    }
  }

  /// Dev measurement (INLOOP_AEC_TEST): speaks a few sentences through the speakers with the mic
  /// open, and logs how much of the host's voice the echo canceller removed. Nobody should talk.
  private func echoTest() {
    voice.inMeeting = false
    voice.presence = "speaking"
    startMic { [weak self] status in
      guard let self else { return }
      Log.write("[aec-test] mic: \(status)")
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
        // Nobody is talking, so any interruption detected here is a false one.
        self.voice.onBargeIn = { Log.write("[aec-test] FALSE barge-in") }
        self.voice.resetEchoStats()
        self.voice.onSpeechDone = { [weak self] _ in
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
            self?.voice.echoReport { r in
              Log.write("[aec-test] \(r)")
              let dir = Log.url.deletingLastPathComponent()
              self?.voice.saveRecordings(to: dir) {
                DispatchQueue.main.async { NSApp.terminate(nil) }
              }
            }
          }
        }
        self.voice.speak(
          id: "aec-test",
          text: "Since last time, I made the bakery name bigger, added the weekend preorder button, and put your hours at the top of the page. Where would you like to start: the header, the preorder button, or the hours?")
      }
    }
  }

  /// Projects are git repos, and on macOS git comes with Apple's command line tools. Without
  /// them, /usr/bin/git is only a stub that asks to install them.
  static func hasDeveloperTools() -> Bool {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
    p.arguments = ["-p"]
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do {
      try p.run()
      p.waitUntilExit()
      return p.terminationStatus == 0
    } catch {
      return false
    }
  }

  private func voices() -> [String: Any] {
    let list = Voice.voices()
    let current = Voice.voice(id: voice.voiceId)
    let label: (AVSpeechSynthesisVoice) -> String = { v in
      v.quality == .premium ? "premium" : v.quality == .enhanced ? "enhanced" : "basic"
    }
    return [
      "voices": list.map { ["id": $0.identifier, "name": $0.name, "quality": label($0)] },
      "selected": current?.identifier ?? "",
      "quality": current.map(label) ?? "basic",
    ]
  }

  private func devices() -> [String: Any] {
    let list = { (input: Bool) in Devices.all(input: input).map { ["id": $0.uid, "name": $0.name] } }
    return [
      "inputs": list(true), "outputs": list(false), "input": voice.inputUID,
      "output": voice.outputUID,
    ]
  }

  // ── events from the service ───────────────────────────────────────────────────────────────

  private func event(_ e: [String: Any]) {
    web.send(event: e)
    switch e["type"] as? String {
    case "presence":
      voice.presence = e["presence"] as? String ?? "thinking"
      if voice.presence == "listening", let samples = fakeSamples {
        fakeSamples = nil
        voice.feedFake(samples)
      }
    case "stage" where status != .meeting:
      status = .meeting
    case "meeting-ended":
      micRequest += 1
      voice.inMeeting = false
      voice.stop()
      status = .building
    case "build":
      if e["status"] as? String == "done" || e["status"] as? String == "failed" {
        status = e["status"] as? String == "done" ? .ready : .idle
        notify(
          id: "build", title: status == .ready ? "Ready for your next meeting" : "The build stopped",
          body: e["text"] as? String ?? "", category: "build")
      }
    case "booked":
      if let when = e["when"] as? String, let id = e["meetingId"] as? String, let project {
        remind(project: project, meetingId: id, when: when)
      }
    default:
      break
    }
  }

  private func shell(_ m: [String: Any]) {
    guard let id = m["id"] as? String else { return }
    switch m["type"] as? String {
    case "screenshot":
      guard let u = (m["url"] as? String).flatMap(URL.init(string:)) else { return }
      let num = { (k: String, d: Double) in CGFloat((m[k] as? NSNumber)?.doubleValue ?? d) }
      screenshotter.take(
        .init(
          url: u, width: num("width", 1280), height: num("height", 800),
          fullPage: m["fullPage"] as? Bool ?? true, maxHeight: num("maxHeight", 6000),
          selector: m["selector"] as? String)
      ) { [weak self] r in
        switch r {
        case .success(let png):
          self?.service?.notify("screenshot:done", [id, png.base64EncodedString()])
        case .failure(let e):
          self?.service?.notify("screenshot:done", [id, NSNull(), e.localizedDescription])
        }
      }
    case "speak":
      voice.speak(id: id, text: m["text"] as? String ?? "")
    case "play":
      if let b64 = m["pcm"] as? String, let pcm = Data(base64Encoded: b64) {
        voice.play(id: id, pcm: pcm, rate: m["rate"] as? Double ?? 24000)
      } else {
        service?.notify("tts:done", [id])
      }
    case "speak-stop":
      voice.stopSpeaking()
    default:
      break
    }
  }

  // ── links and notifications ───────────────────────────────────────────────────────────────

  func open(link url: URL) {
    showWindow()
    service?.call("link:resolve", [url.absoluteString]) { [weak self] r in
      guard let self, case .success(let info) = r else { return }
      if self.rendererReady {
        self.web.send(event: ["type": "open-link", "link": info])
      } else {
        self.pendingLink = info
      }
    }
  }

  private func notify(id: String, title: String, body: String, category: String, link: String? = nil,
                      at date: Date? = nil) {
    let c = UNMutableNotificationContent()
    c.title = title
    c.body = body
    c.categoryIdentifier = category
    c.sound = .default
    if let link { c.userInfo = ["link": link] }
    let trigger = date.map {
      UNCalendarNotificationTrigger(
        dateMatching: Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: $0),
        repeats: false)
    }
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: id, content: c, trigger: trigger))
  }

  /// Five minutes before a booked meeting: a notification whose Join opens the pre-join screen.
  /// Permission is asked here, the first time there's actually something to remind you of.
  private func remind(project: String, meetingId: String, when: String) {
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    let iso = ISO8601DateFormatter()
    guard let date = iso.date(from: when) else { return }
    let at = date.addingTimeInterval(-5 * 60)
    guard at > Date() else { return }
    notify(
      id: "meeting-\(meetingId)", title: "Meeting in 5 minutes",
      body: "Claude is ready to show what it built.", category: "meeting",
      link: "inloop://session/\(project)/\(meetingId)", at: at)
  }
}

/// Dev only (INLOOP_DEBUG_DIR): run `cmd.js` in the window, write `result.json` and `snap.png`.
/// It's how the spike is driven and screenshotted without clicking.
final class DebugHook {
  let dir: URL
  let web: WebShell
  var timer: Timer?

  init(dir: URL, web: WebShell) {
    self.dir = dir
    self.web = web
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.tick() }
    // The menu bar as built, for checking it without clicking through it.
    DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self] in
      guard let self, let menu = NSApp.mainMenu else { return }
      try? Self.describe(menu).write(
        to: dir.appendingPathComponent("menu.txt"), atomically: true, encoding: .utf8)
    }
  }

  static func describe(_ menu: NSMenu, depth: Int = 0) -> String {
    menu.items.map { item in
      let pad = String(repeating: "  ", count: depth)
      if item.isSeparatorItem { return "\(pad)---" }
      let mods = item.keyEquivalentModifierMask
      let key =
        item.keyEquivalent.isEmpty
        ? ""
        : " [" + (mods.contains(.control) ? "⌃" : "") + (mods.contains(.option) ? "⌥" : "")
          + (mods.contains(.shift) ? "⇧" : "") + (mods.contains(.command) ? "⌘" : "")
          + item.keyEquivalent + "]"
      let action = item.action.map { " (\(NSStringFromSelector($0)))" } ?? ""
      let line = "\(pad)\(item.title)\(key)\(action)\(item.isHidden ? " hidden" : "")"
      return item.submenu.map { line + "\n" + describe($0, depth: depth + 1) } ?? line
    }.joined(separator: "\n")
  }

  private func tick() {
    // Only once the app's page has loaded; a command run against the blank document that
    // precedes it is lost when the page replaces it (seen on slow Rosetta launches).
    guard !web.view.isLoading, web.view.url?.scheme == "inloop-app" else { return }
    let cmd = dir.appendingPathComponent("cmd.js")
    guard let js = try? String(contentsOf: cmd, encoding: .utf8) else { return }
    try? FileManager.default.removeItem(at: cmd)
    web.view.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { [weak self] r in
      guard let self else { return }
      let value: Any
      switch r {
      case .success(let v): value = ["ok": true, "value": v]
      case .failure(let e): value = ["ok": false, "error": "\(e)"]
      }
      let json = WebShell.json(value) ?? "{\"ok\":false,\"error\":\"unserializable\"}"
      self.web.view.takeSnapshot(with: nil) { image, _ in
        if let tiff = image?.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
          let png = rep.representation(using: .png, properties: [:])
        {
          try? png.write(to: self.dir.appendingPathComponent("snap.png"))
        }
        try? json.write(to: self.dir.appendingPathComponent("result.json"), atomically: true, encoding: .utf8)
      }
    }
  }
}
