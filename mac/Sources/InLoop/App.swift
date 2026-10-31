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
      if model.status == .disconnected {
        // The same action as the window's Restart, for when the window is closed.
        Button("Restart Background Service") { model.restartAfterLoss() }
      }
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

/// The menu bar item's line. The service states say what the window says (Recovery.tsx).
enum Status: Equatable {
  case starting, idle, meeting, building, ready, reconnecting, disconnected
  var label: String {
    switch self {
    case .starting: return "Starting…"
    case .idle: return "No meeting right now"
    case .meeting: return "In a meeting"
    case .building: return "Building until your next meeting"
    case .ready: return "Ready for your next meeting"
    case .reconnecting: return "Reconnecting…"
    case .disconnected: return "Lost the connection to the background service"
    }
  }
  var symbol: String {
    switch self {
    case .meeting: return "waveform.circle.fill"
    case .building: return "hammer.circle"
    case .ready: return "checkmark.circle"
    case .reconnecting: return "arrow.triangle.2.circlepath.circle"
    case .disconnected: return "exclamationmark.circle"
    default: return "circle.circle"
    }
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  func applicationWillFinishLaunching(_ n: Notification) {
    // A write to the service after it died must fail as an error, not kill the app with SIGPIPE.
    signal(SIGPIPE, SIG_IGN)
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
  ) {
    let id = n.request.identifier
    DispatchQueue.main.async {
      let options = AppModel.shared.presentation()
      Log.write("[notify] showing \(id) (banner \(options.contains(.banner)), sound \(options.contains(.sound)))")
      done(options)
    }
  }

  func userNotificationCenter(
    _ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    // A click opens that meeting's or that project's pre-join (the notice's inloop:// link).
    let url = (r.notification.request.content.userInfo["link"] as? String).flatMap(URL.init(string:))
    DispatchQueue.main.async {
      if let url { AppModel.shared.open(link: url) } else { AppModel.shared.showWindow() }
      done()
    }
  }
}

final class AppModel: ObservableObject {
  static let shared = AppModel()

  @Published var status: Status = .starting {
    // Automated runs check the menu bar's line against the window's.
    didSet { debug?.write("status.txt", status.label) }
  }
  let repo: URL
  let web: WebShell
  private var service: Service?
  private let voice = Voice()
  private let transcriber = Transcriber()
  private let screenshotter = Screenshotter()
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
    web.onPageCrash = { [weak self] in self?.pageCrashed() }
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
      Log.write("[service] started (pid \(s.pid))")
      s.onReady = { [weak self, weak s] in
        guard let self, self.service === s else { return }
        self.serviceReady()
      }
      s.onEvent = { [weak self] e in self?.event(e) }
      s.onShell = { [weak self] m in self?.shell(m) }
      s.onExit = { [weak self, weak s] how in
        // A restart (new account settings) replaces the service; only the current one counts.
        guard let self, self.service === s else { return }
        self.serviceDied("The background service \(how).")
      }
    } catch {
      service = nil
      serviceDied("The background service couldn't start: \(error.localizedDescription)")
    }
  }

  // ── when the service stops ────────────────────────────────────────────────────────────────
  // It restarts by itself once, after a short pause. If it stops again within a minute of that,
  // the window shows "Lost the connection…" with Restart, and so does the menu bar. Either way,
  // once a new service is ready the window reloads to home: whatever it showed (a meeting, a
  // build's progress) belonged to the process that's gone.

  private var serviceState = "running"
  private var serviceDetail = ""
  /// When the service was last restarted, by itself or by Restart.
  private var restartedAt: Date?
  /// Set while a recovery is under way: the window reloads, and is told why, when it's done.
  private var recovering: [String: Any]?
  /// What the window had typed, kept here because this outlives the page.
  private var drafts: Any = [Any]()
  /// Handed to the window once, after a recovery reload.
  private var recovery: [String: Any]?

  private func setServiceState(_ state: String, _ detail: String = "") {
    serviceState = state
    if !detail.isEmpty { serviceDetail = detail }
    var e: [String: Any] = ["type": "service", "state": state]
    if !serviceDetail.isEmpty { e["detail"] = serviceDetail }
    web.send(event: e)
  }

  private func serviceDied(_ detail: String) {
    Log.write("[service] \(detail)")
    service = nil
    // The meeting ran in the service: stop listening for it.
    let inMeeting = meetingOpen
    meetingOpen = false
    stopCapture()
    if recovering == nil { recovering = ["reason": "service", "meeting": inMeeting] }
    if let last = restartedAt, Date().timeIntervalSince(last) < 60 {
      status = .disconnected
      let again = "It stopped again less than a minute after restarting."
      setServiceState("lost", "\(detail) \(again)")
      return
    }
    status = .reconnecting
    setServiceState("reconnecting", detail)
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
      guard let self, self.service == nil, self.status == .reconnecting else { return }
      self.restartedAt = Date()
      self.startService()
    }
  }

  private func serviceReady() {
    status = .idle
    if serviceState != "running" { setServiceState("running") }
    if var r = recovering {
      recovering = nil
      Log.write("[service] running again; reloading the window")
      r["drafts"] = drafts
      recovery = r
      web.reloadApp()
    }
    syncReminders()
  }

  /// Restart, from the window or the menu bar, after the service was lost.
  func restartAfterLoss() {
    guard service == nil, status == .disconnected else { return }
    Log.write("[service] restarting at the person's request")
    restartedAt = Date()
    status = .reconnecting
    setServiceState("reconnecting")
    startService()
  }

  /// WebKit's page process crashed: the page reloads (WebShell). A meeting can't continue in a
  /// window that no longer shows it, so it ends as if you'd left; drafts come back from here.
  private func pageCrashed() {
    let inMeeting = meetingOpen
    // Whatever the page had the mic on for (pre-join's preview, a meeting) is gone with it, and
    // a permission answer still on its way mustn't start it again.
    stopCapture()
    if inMeeting {
      meetingOpen = false
      service?.call("meeting:leave") { r in Log.write("[web] left the meeting after the crash: \(r)") }
    }
    recovery = ["reason": "webkit", "meeting": inMeeting, "drafts": drafts]
  }

  /// Is a meeting open? Tracked here, not read from the menu bar's status, which a build of
  /// another project finishing could change mid-meeting (Codex review).
  private var meetingOpen = false

  private func stopCapture() {
    micRequest += 1
    voice.inMeeting = false
    voice.stop()
    voice.stopSpeaking()
    fakeSamples = nil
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
    // Quitting isn't a crash: the exit that follows mustn't start a restart.
    let s = service
    service = nil
    s?.stop()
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
    guard let service else { return reply(.failure(Service.Failure(message: Service.lostMessage))) }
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
    case "app:service":
      var s: [String: Any] = ["state": serviceState]
      if !serviceDetail.isEmpty { s["detail"] = serviceDetail }
      reply(.success(s))
    case "app:restart-service":
      restartAfterLoss()
      reply(.success(NSNull()))
    case "app:stash":
      // Fire and forget, every couple of seconds while something is typed.
      if let d = params.first, d is [Any] { drafts = d }
    case "app:recovery":
      reply(.success(recovery ?? NSNull()))
      recovery = nil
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
      service.call(method, params) { [weak self] r in
        if case .success = r {
          self?.meetingOpen = true
          self?.startVoice()
          // The meeting is on: its reminder, and any "Claude is ready", are now stale.
          if let p = params.first as? String { self?.clearNotices(project: p) }
        }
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
      meetingOpen = false
      micRequest += 1
      voice.inMeeting = false
      voice.stop()
      status = .building
    case "error":
      // The service's only `error` event: the meeting stopped without ending normally.
      meetingOpen = false
    case "build":
      if e["status"] as? String == "done" || e["status"] as? String == "failed" {
        // Another project's build finishing doesn't make a meeting in progress "ready".
        if !meetingOpen { status = e["status"] as? String == "done" ? .ready : .idle }
        // The service decides whether it earns a notification (notices.ts, the nudge limit).
        if let notice = e["notice"] as? [String: Any] { post(notice, category: "build") }
        syncReminders()
      }
    case "booked", "projects-changed":
      // A booking made, held early, rebooked or cancelled: bring the reminders in line.
      syncReminders()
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

  // What to notify, and when, is the service's call (src/service/notices.ts): reminders five
  // minutes before each booking, one per project and booking, and at most one build notice a day
  // per project. The shell posts them, keeps the pending reminders in line with the service's
  // plan, and clears a project's notices when its meeting starts.

  /// Automated runs (INLOOP_DEBUG_DIR) write notifications to `notifications.json` there instead
  /// of the person's Notification Center, unless INLOOP_DEBUG_NOTIFY=1.
  private lazy var recordedNotices: [String: [String: Any]]? = {
    let env = ProcessInfo.processInfo.environment
    return env["INLOOP_DEBUG_DIR"] != nil && env["INLOOP_DEBUG_NOTIFY"] != "1" ? [:] : nil
  }()
  private var syncQueued = false

  /// Banner and sound when In the Loop isn't in front. In front, the window already shows what
  /// changed: a quiet banner, and in a meeting not even that (it waits in Notification Center).
  func presentation() -> UNNotificationPresentationOptions {
    let visible = NSApp.windows.contains { $0.canBecomeMain && $0.isVisible && !$0.isMiniaturized }
    if !NSApp.isActive || !visible { return [.banner, .list, .sound] }
    return meetingOpen ? [.list] : [.banner, .list]
  }

  private func post(_ n: [String: Any], category: String) {
    guard let id = n["id"] as? String else { return }
    if recordedNotices != nil {
      recordedNotices?[id] = n.merging(["category": category]) { a, _ in a }
      return writeRecordedNotices()
    }
    let c = UNMutableNotificationContent()
    c.title = n["title"] as? String ?? "In the Loop"
    c.body = n["body"] as? String ?? ""
    c.categoryIdentifier = category
    c.sound = .default
    c.threadIdentifier = n["project"] as? String ?? ""
    if let link = n["link"] as? String { c.userInfo = ["link": link] }
    var trigger: UNNotificationTrigger?
    if let at = (n["at"] as? String).flatMap(Self.parseISO) {
      guard at > Date() else { return }
      trigger = UNCalendarNotificationTrigger(
        dateMatching: Calendar.current.dateComponents(
          [.year, .month, .day, .hour, .minute, .second], from: at),
        repeats: false)
    }
    let center = UNUserNotificationCenter.current()
    // Asked the first time there's actually something to tell you; a no-op after that.
    center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
    // The same identifier replaces a pending reminder (a rebooking) or an older build notice.
    center.add(UNNotificationRequest(identifier: id, content: c, trigger: trigger))
    Log.write("[notify] \(id) \(trigger == nil ? "now" : "at \(n["at"] as? String ?? "")")")
  }

  private static func parseISO(_ s: String) -> Date? {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
  }

  private static func isReminder(_ id: String) -> Bool {
    // `meeting-<booking>` is how reminders were named before they carried the project.
    id.hasPrefix("meeting:") || id.hasPrefix("meeting-")
  }

  /// Makes the pending reminders exactly the service's plan: adds and updates its reminders, and
  /// removes any other (a meeting held early, rebooked or cancelled). Coalesced: events come in
  /// bursts during a build.
  private func syncReminders() {
    guard !syncQueued else { return }
    syncQueued = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
      guard let self else { return }
      self.syncQueued = false
      self.service?.call("notices:plan") { [weak self] r in
        guard let self, case .success(let v) = r, let plan = v as? [String: Any],
          let reminders = plan["reminders"] as? [[String: Any]]
        else { return }
        let wanted = Set(reminders.compactMap { $0["id"] as? String })
        let apply = { (pending: [String]) in
          let stale = pending.filter { Self.isReminder($0) && !wanted.contains($0) }
          self.removePending(stale)
          for n in reminders { self.post(n, category: "meeting") }
        }
        if let recorded = self.recordedNotices {
          apply(Array(recorded.keys))
        } else {
          UNUserNotificationCenter.current().getPendingNotificationRequests { reqs in
            let ids = reqs.map(\.identifier)
            DispatchQueue.main.async { apply(ids) }
          }
        }
      }
    }
  }

  /// A project's meeting started: its pending reminder and any notice already showing are stale.
  private func clearNotices(project p: String) {
    let mine = { (id: String) in id.hasPrefix("meeting:\(p):") || id == "build:\(p)" || id == "build" }
    if let recorded = recordedNotices {
      removePending(recorded.keys.filter(mine))
      return
    }
    let center = UNUserNotificationCenter.current()
    center.getPendingNotificationRequests { reqs in
      center.removePendingNotificationRequests(withIdentifiers: reqs.map(\.identifier).filter(mine))
    }
    center.getDeliveredNotifications { list in
      center.removeDeliveredNotifications(withIdentifiers: list.map(\.request.identifier).filter(mine))
    }
    syncReminders()
  }

  private func removePending(_ ids: [String]) {
    guard !ids.isEmpty else { return }
    if recordedNotices != nil {
      for id in ids { recordedNotices?.removeValue(forKey: id) }
      return writeRecordedNotices()
    }
    UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ids)
  }

  private func writeRecordedNotices() {
    guard let dir = ProcessInfo.processInfo.environment["INLOOP_DEBUG_DIR"],
      let json = WebShell.json(recordedNotices ?? [:])
    else { return }
    try? json.write(
      to: URL(fileURLWithPath: dir).appendingPathComponent("notifications.json"), atomically: true,
      encoding: .utf8)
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

  func write(_ name: String, _ text: String) {
    try? text.write(to: dir.appendingPathComponent(name), atomically: true, encoding: .utf8)
  }

  private func tick() {
    // The page's WebKit process, for tests that crash it on purpose (a private property).
    if let pid = (web.view.value(forKey: "_webProcessIdentifier") as? NSNumber)?.intValue, pid > 0 {
      write("webpid.txt", "\(pid)")
    }
    write("url.txt", web.view.url?.absoluteString ?? "")
    // What Notification Center holds for this app (only with INLOOP_DEBUG_NOTIFY=1 is it real).
    let center = UNUserNotificationCenter.current()
    center.getNotificationSettings { [weak self] settings in
      center.getDeliveredNotifications { delivered in
        center.getPendingNotificationRequests { pending in
          let lines =
            ["authorization \(settings.authorizationStatus.rawValue) alert \(settings.alertSetting.rawValue)"]
            + delivered.map { "delivered \($0.request.identifier): \($0.request.content.body)" }
            + pending.map { "pending \($0.identifier)" }
          self?.write("notification-center.txt", lines.joined(separator: "\n"))
        }
      }
    }
    // `snap` (an empty file): a snapshot of whatever page is showing, the fallback page included.
    let snap = dir.appendingPathComponent("snap")
    if FileManager.default.fileExists(atPath: snap.path) {
      try? FileManager.default.removeItem(at: snap)
      web.view.takeSnapshot(with: nil) { [weak self] image, _ in
        guard let self, let tiff = image?.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
          let png = rep.representation(using: .png, properties: [:])
        else { return }
        try? png.write(to: self.dir.appendingPathComponent("page.png"))
      }
    }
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
