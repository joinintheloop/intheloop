import AVFoundation
import AppKit
import SwiftUI
import UniformTypeIdentifiers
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
      // Settings… opens the window's settings (About me, Claude account, Connected tools, Audio
      // and voice) over Home, as ⌘, does in any Mac app. The trace viewer is a developer tool, so
      // it lives here in Window rather than on Home.
      CommandGroup(replacing: .appSettings) {
        Button("Settings…") { AppModel.shared.menuCommand("settings") }
          .keyboardShortcut(",")
      }
      CommandGroup(before: .windowList) {
        if AppModel.developer {
          Button("Trace") { AppModel.shared.menuCommand("trace") }
            .keyboardShortcut("d", modifiers: [.command, .shift])
          Divider()
        }
      }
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
    // One copy at a time per home folder (the DMG's copy and the one in Applications, say): two
    // would each run a service on the same loops. A run with its own home (the smoke tests,
    // beside the owner's app) holds a different lock, so neither blocks the other.
    if !Self.claimHome() {
      if let id = Bundle.main.bundleIdentifier {
        NSRunningApplication.runningApplications(withBundleIdentifier: id)
          .first(where: { $0 != NSRunningApplication.current && !$0.isTerminated })?.activate()
      }
      exit(0)
    }
  }

  /// Takes this home's lock for the life of the process; false when another copy holds it.
  private static var homeLock: Int32 = -1
  static func claimHome() -> Bool {
    let env = ProcessInfo.processInfo.environment
    let home = env["INLOOP_HOME"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
      ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("InTheLoop")
    try? FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    let fd = open(home.appendingPathComponent(".app.lock").path, O_CREAT | O_RDWR, 0o644)
    // Can't make the file (a read-only home): don't refuse to launch over it.
    guard fd >= 0 else { return true }
    if flock(fd, LOCK_EX | LOCK_NB) != 0 {
      close(fd)
      return false
    }
    homeLock = fd
    return true
  }

  /// ⌘Q in a meeting or under a build asks first: it's a habit, and it used to end both silently.
  func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
    let model = AppModel.shared
    // Automated runs quit without anyone to answer.
    let env = ProcessInfo.processInfo.environment
    if env["INLOOP_FAKE_MIC"] != nil || env["INLOOP_DEBUG_DIR"] != nil { return .terminateNow }
    guard model.status == .meeting || model.status == .building else { return .terminateNow }
    let meeting = model.status == .meeting
    let alert = NSAlert()
    alert.messageText = meeting ? "Leave the meeting and quit?" : "Claude is still building"
    alert.informativeText = meeting
      ? "What you've said so far is kept."
      : "Quit now and it picks up where it left off when you open In the Loop again. Closing the window instead keeps it building."
    alert.addButton(withTitle: meeting ? "Leave and Quit" : "Quit")
    alert.addButton(withTitle: meeting ? "Stay" : "Keep Building")
    NSApp.activate()
    guard alert.runModal() == .alertFirstButtonReturn else { return .terminateCancel }
    guard meeting else { return .terminateNow }
    // Let the meeting close out (its notes and record) before the service goes.
    model.leaveMeeting { NSApp.reply(toApplicationShouldTerminate: true) }
    return .terminateLater
  }

  func applicationDidFinishLaunching(_ n: Notification) {
    UNUserNotificationCenter.current().delegate = self
    // Closing the window on a meeting leaves it, as closing a call's window does; before, the
    // meeting went on with no window, the mic live and Claude still talking.
    NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: nil, queue: .main) { n in
      guard let w = n.object as? NSWindow, w.canBecomeMain else { return }
      AppModel.shared.leaveMeeting {}
    }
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
    // ADR-074: the phone hears that the Mac is going to sleep (so it can say "asleep", not
    // "not answering"), and Connect hears it woke without waiting for the next heartbeat.
    let ws = NSWorkspace.shared.notificationCenter
    ws.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { _ in
      AppModel.shared.power("sleep")
    }
    ws.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { _ in
      AppModel.shared.power("wake")
    }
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
    didSet {
      debug?.write("status.txt", status.label)
      keepAwake(status == .building || status == .meeting)
      applyPendingRestart()
    }
  }
  /// Loops with a build running (by their build events).
  private var building = Set<String>()
  private func applyPendingRestart() {
    guard pendingRestart, building.isEmpty, status != .meeting, status != .building, status != .starting
    else { return }
    pendingRestart = false
    Log.write("[service] restarting for the account change made earlier")
    _ = restartService()
  }
  /// An account change made mid-meeting or mid-build: applied when that ends.
  private var pendingRestart = false
  /// Held while Claude builds or a meeting runs, so the Mac doesn't idle-sleep under the work.
  /// (Closing a laptop's lid still sleeps it; the build picks up when the app is next running.)
  private var awake: NSObjectProtocol?
  private func keepAwake(_ on: Bool) {
    if on, awake == nil {
      awake = ProcessInfo.processInfo.beginActivity(
        options: [.idleSystemSleepDisabled], reason: "Claude is working between meetings")
    } else if !on, let a = awake {
      ProcessInfo.processInfo.endActivity(a)
      awake = nil
    }
  }
  let repo: URL
  let web: WebShell
  /// A downloaded app carries its own service and window; a dev build runs them from the repo.
  static let isPackaged: Bool = {
    guard let res = Bundle.main.resourceURL else { return false }
    return FileManager.default.fileExists(atPath: res.appendingPathComponent("service").path)
      || FileManager.default.fileExists(atPath: res.appendingPathComponent("renderer").path)
  }()
  /// Developer tools (the trace viewer) show in a dev build, or once switched on:
  /// `defaults write <bundle id> developer -bool YES`.
  static var developer: Bool { !isPackaged || UserDefaults.standard.bool(forKey: "developer") }
  static var versionLine: String {
    let info = Bundle.main.infoDictionary
    let v = info?["CFBundleShortVersionString"] as? String ?? "0"
    let b = info?["CFBundleVersion"] as? String ?? "0"
    return "\(v) (\(b))"
  }
  private var service: Service?
  private let voice = Voice()
  private let transcriber = Transcriber()
  /// The utterance being recognized while it's said (ADR-071), if Apple's recognizer is in use.
  private var liveWords: LiveRecognition?
  private let screenshotter = Screenshotter()
  private var pendingLink: Any?
  private var rendererReady = false
  private var debug: DebugHook?
  /// INLOOP_FAKE_MIC's recordings still to play, one each time the floor opens.
  private var fakeSamples: [[Float]] = []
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
    Log.rotate()
    Log.write("--- In the Loop shell starting" + (Self.isPackaged ? " (\(Self.versionLine))" : " (repo \(repo.path))"))
    startService()
    web.onCall = { [weak self] method, params, reply in self?.call(method, params, reply) }
    web.onPageCrash = { [weak self] in self?.pageCrashed() }
    // Your speech, as the window sees it (ADR-071): live words while you talk, then `sent` when
    // it ends and goes to be understood (Claude is thinking from then), or `dropped` when it
    // comes to nothing, so the window never waits on a turn that isn't coming.
    let utterance = { [weak self] (state: String) in
      self?.web.send(event: ["type": "utterance", "state": state])
    }
    voice.onSpeechStart = { [weak self] start in
      guard let self, self.voice.inMeeting else { return }
      self.liveWords?.cancel()
      self.liveWords = self.transcriber.live { [weak self] text in
        self?.web.send(event: ["type": "you-partial", "text": text])
      }
      self.liveWords?.append(start)
    }
    voice.onSpeechFrame = { [weak self] f in self?.liveWords?.append(f) }
    voice.onSpeechDropped = { [weak self] in
      self?.liveWords?.cancel()
      self?.liveWords = nil
      utterance("dropped")
    }
    voice.onUtterance = { [weak self] samples, wav in
      guard let self else { return }
      let target: Any = self.pointedTarget ?? NSNull()
      let live = self.liveWords
      self.liveWords = nil
      utterance("sent")
      let say = { (text: String) in
        self.service?.call("meeting:say", [text, target]) { r in
          if case .failure = r { utterance("dropped") }
        }
      }
      let viaService = {
        self.service?.call("meeting:audio", [["base64": wav.base64EncodedString()], target]) { r in
          // Lengths, not words: the log is kept, and what was said isn't its business.
          switch r {
          case .success(let v): Log.write("[voice] transcription: \((v as? String ?? "").count) characters")
          case .failure(let e): Log.write("[voice] transcription failed: \(e.localizedDescription)")
          }
          switch r {
          case .failure(let e):
            utterance("dropped")
            let text = self.transcriber.dictationOff
              ? "Claude can't hear you because Dictation is off. Turn it on in System Settings → Keyboard → Dictation, or type instead."
              : "Claude can't hear you on this Mac yet. Allow Speech Recognition for In the Loop in System Settings, under Privacy & Security, or type instead."
            self.web.send(event: ["type": "note", "text": text, "show": true])
          case .success(let v):
            if (v as? String ?? "").isEmpty { utterance("dropped") }
          }
        }
      }
      // Apple's on-device recognizer when it's allowed; whisper.cpp in the service otherwise.
      let recognized = { [weak self] (r: Result<String, Error>, again: Bool) in
        switch r {
        case .success(let text) where !text.isEmpty:
          say(text)
        case .success:
          utterance("dropped")
        case .failure(let e) where Transcriber.isDictationOff(e):
          // Siri and Dictation are off: this and later turns go to whisper.cpp instead.
          Log.write("[voice] Dictation is off; using the service's transcription")
          viaService()
        case .failure(let e) where again:
          // Live recognition failed: the whole utterance once more, as it used to be done.
          Log.write("[voice] live recognition failed (\(e)); recognizing the utterance")
          self?.transcriber.transcribe(samples) { r in
            switch r {
            case .success(let text) where !text.isEmpty: say(text)
            case .failure(let e) where Transcriber.isDictationOff(e): viaService()
            case .failure(let e):
              Log.write("[voice] recognition failed: \(e)")
              utterance("dropped")
              self?.web.send(event: ["type": "note", "text": "Couldn't make out that last bit. Say it again, or type it.", "show": true])
            case .success: utterance("dropped")
            }
          }
        case .failure(let e):
          Log.write("[voice] recognition failed: \(e)")
          utterance("dropped")
          self?.web.send(event: ["type": "note", "text": "Couldn't make out that last bit. Say it again, or type it.", "show": true])
        }
      }
      if let live {
        live.finish { r in
          Log.write("[voice] live recognition final")
          recognized(r, true)
        }
        return
      }
      if self.transcriber.available {
        self.transcriber.transcribe(samples) { r in recognized(r, false) }
        return
      }
      viaService()
    }
    voice.onLevel = { [weak self] level, hearing in
      self?.web.send(event: ["type": "mic", "level": level, "hearing": hearing])
    }
    // Talking while muted (ADR-092): the window may have Claude say so, beside the mic.
    voice.onMutedTalk = { [weak self] in
      Log.write("[voice] talking while muted")
      self?.web.send(event: ["type": "muted-talk"])
    }
    voice.onBargeIn = { [weak self] in
      self?.web.send(event: ["type": "utterance", "state": "barge-in"])
      self?.voice.stopSpeaking()
      self?.service?.notify("tts:stop")
    }
    voice.onSpeechDone = { [weak self] id in
      // The pre-join speaker test isn't the meeting's speech.
      if !id.hasPrefix("test-") { self?.service?.notify("tts:done", [id]) }
    }
    voice.onStatus = { [weak self] s in self?.web.send(event: s) }
    // Devices plugged in or out, a new system default, or the app back at the front (say, from
    // System Settings): the window looks again at devices, permissions and speech (Codex 13, 15).
    Devices.observe { [weak self] in self?.devicesChanged("devices") }
    NotificationCenter.default.addObserver(
      forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main
    ) { [weak self] _ in
      self?.devicesChanged("activated")
    }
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
    if ProcessInfo.processInfo.environment["INLOOP_CUE_TEST"] != nil { cueTest() }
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
      let launch: Service.Launch
      if let packaged = Service.Launch.packaged() {
        launch = packaged
      } else if Self.isPackaged {
        // A downloaded copy with parts missing: never the developer's way of starting.
        throw Service.Failure(message: "This copy of In the Loop is incomplete. Download it again and replace this one.")
      } else {
        launch = try Service.Launch.dev(repo: repo)
      }
      let s = try Service(launch)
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
  private var meetingOpen = false {
    didSet { if !meetingOpen { meetingLeft.forEach { $0() }; meetingLeft = [] } }
  }
  private var meetingLeft: [() -> Void] = []

  /// Leaves the meeting in this window, if there is one, and calls back once it has ended (or
  /// after a few seconds, so quitting never hangs on it).
  func leaveMeeting(_ done: @escaping () -> Void) {
    guard meetingOpen, let service else { return done() }
    var called = false
    let once = { if !called { called = true; done() } }
    meetingLeft.append(once)
    DispatchQueue.main.asyncAfter(deadline: .now() + 8) { once() }
    service.call("meeting:leave") { r in
      if case .failure = r { once() }
    }
  }

  // ── the call's sounds (ADR-075) ──────────────────────────────────────────────────────────

  /// Soft sounds as in a video call: joining, leaving, a card landing, a decision made. On
  /// unless turned off in Settings › Audio and voice.
  static var soundsOn: Bool {
    get { UserDefaults.standard.object(forKey: "callSounds") as? Bool ?? true }
    set { UserDefaults.standard.set(newValue, forKey: "callSounds") }
  }
  /// This meeting's leaving sound has played (leaving, then the meeting ending, is one goodbye),
  /// and when it will have finished.
  private var leftSoundPlayed = false
  private var leftSoundEnds = Date.distantPast

  private func sound(_ cue: CallCue) {
    guard Self.soundsOn else { return }
    voice.playCue(cue)
  }

  /// The leaving sound, once per meeting, as you leave or as it ends.
  private func soundLeaving() {
    guard meetingOpen, !leftSoundPlayed else { return }
    leftSoundPlayed = true
    guard Self.soundsOn else { return }
    leftSoundEnds = Date().addingTimeInterval(CallSound.duration(.leave) + 0.1)
    sound(.leave)
  }

  private func stopCapture() {
    micRequest += 1
    voice.questionPending = false
    voice.answerWanted = false
    voice.inMeeting = false
    voice.stop()
    voice.stopSpeaking()
    fakeSamples = []
  }

  /// New account settings take effect in a fresh service process (they're in its environment).
  private func restartService() -> Bool {
    if status == .meeting || status == .building || !building.isEmpty {
      // Not under a meeting or a build: it's applied as soon as that ends.
      pendingRestart = true
      return false
    }
    let old = service
    service = nil
    old?.stop()
    startService()
    return true
  }

  /// The Mac is about to sleep, or woke (ADR-074): the phone service tells the phones.
  func power(_ state: String) {
    service?.notify("mac:power", [state])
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

  /// A menu bar command the window carries out ("settings", "trace"): it decides whether the
  /// current screen allows it (settings wait while a meeting is open).
  func menuCommand(_ command: String) {
    showWindow()
    guard rendererReady else { return }
    web.send(event: ["type": "menu", "command": command])
  }

  // ── calls from the window ─────────────────────────────────────────────────────────────────

  private func call(_ method: String, _ params: [Any], _ reply: @escaping (Result<Any, Error>) -> Void) {
    if method.hasPrefix("account:") || method.hasPrefix("media:") || method.hasPrefix("app:")
      || method == "voice:hold"
      || method == "voice:target"
      || method == "voice:mark"
      || method == "voice:start"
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
      reply(.success(["git": Self.hasDeveloperTools(), "developer": Self.developer, "version": Self.versionLine]))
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
    case "app:open-terminal":
      // Connect Claude's install line goes into Terminal (B14). Opened, never typed into.
      let terminal = URL(fileURLWithPath: "/System/Applications/Utilities/Terminal.app")
      NSWorkspace.shared.openApplication(at: terminal, configuration: NSWorkspace.OpenConfiguration()) {
        _, error in
        DispatchQueue.main.async {
          if let error {
            Log.write("[app] Terminal didn't open: \(error.localizedDescription)")
            reply(.failure(Service.Failure(message: "Couldn't open Terminal. Find it with ⌘ Space.")))
          } else {
            reply(.success(NSNull()))
          }
        }
      }
    case "app:login-item":
      reply(.success(LoginItem.state()))
    case "app:set-login-item":
      do {
        let state = try LoginItem.set(params.first as? Bool ?? false)
        reply(.success(state))
      } catch {
        reply(.failure(error))
      }
    case "app:login-item-settings":
      LoginItem.openSettings()
      reply(.success(NSNull()))
    case "app:tip":
      // A tip's moment (ADR-092): shown, dismissed, showMe or noMore, by tip id. Fire and
      // forget; this log is where which tips help is read, on this Mac only.
      let clean = { (v: Any?) -> String in
        String((v as? String ?? "").prefix(40)).filter { $0.isLetter || $0.isNumber || "-_".contains($0) }
      }
      Log.write("[tip] \(clean(params.count > 1 ? params[1] : nil)) \(clean(params.first))")
    case "app:stash":
      // Fire and forget, every couple of seconds while something is typed.
      if let d = params.first, d is [Any] { drafts = d }
    case "app:recovery":
      reply(.success(recovery ?? NSNull()))
      recovery = nil
    case "app:fullscreen":
      // Presenting a piece of work (ADR-084): the window full screen, and back after.
      let on = params.first as? Bool ?? false
      if let w = NSApp.keyWindow ?? NSApp.mainWindow, w.canBecomeMain,
        w.styleMask.contains(.fullScreen) != on
      {
        w.toggleFullScreen(nil)
      }
      reply(.success(NSNull()))
    case "account:status":
      // Off the main thread: it asks Claude Code whether it's signed in (B4).
      DispatchQueue.global(qos: .userInitiated).async {
        let status = Account.status()
        DispatchQueue.main.async { reply(.success(status)) }
      }
      return
    case "account:set-key":
      let key = (params.first as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      Account.validate(key) { [weak self] problem in
        guard let self else { return }
        if let problem { return reply(.failure(Service.Failure(message: problem))) }
        do {
          try Account.saveKey(key)
          Account.mode = .apiKey
          _ = self.restartService()
        } catch {
          return reply(.failure(Service.Failure(message: "Couldn't save the key in the Keychain.")))
        }
        // Kept even with no credit, so adding some in the Console is all that's left (B3).
        Account.outOfCredit(key) { empty in
          var status = Account.status()
          if empty { status["noCredit"] = true }
          reply(.success(status))
        }
      }
      return
    case "account:credit":
      // Back from Billing with the no-credit line up: look again (B3).
      guard Account.mode == .apiKey, let key = Account.apiKey() else {
        return reply(.success(["noCredit": false]))
      }
      Account.outOfCredit(key) { empty in reply(.success(["noCredit": empty])) }
      return
    case "account:use-login":
      Account.mode = .login
      _ = restartService()
      reply(.success(Account.status()))
    case "account:install-claude":
      // B35: Anthropic's installer, run by the app, so nobody pastes a line into Terminal.
      ClaudeSetup.install { problem in
        if let problem { return reply(.failure(Service.Failure(message: problem))) }
        DispatchQueue.global(qos: .userInitiated).async {
          let status = Account.status()
          DispatchQueue.main.async { reply(.success(status)) }
        }
      }
      return
    case "account:sign-in":
      // B35: Claude Code's own browser sign-in; once it's done, meetings run on that login.
      ClaudeSetup.signIn { [weak self] problem in
        if let problem { return reply(.failure(Service.Failure(message: problem))) }
        Account.mode = .login
        _ = self?.restartService()
        DispatchQueue.global(qos: .userInitiated).async {
          let status = Account.status()
          DispatchQueue.main.async { reply(.success(status)) }
        }
      }
      return
    case "account:cancel-sign-in":
      ClaudeSetup.cancelSignIn()
      reply(.success(NSNull()))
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
    case "voice:mark":
      // A moment from the window, timed by the shell's log (the orb turning to listen).
      let what = String((params.first as? String ?? "").prefix(80)).filter { $0.isLetter || $0.isNumber || " .:-_=".contains($0) }
      Log.write("[orb] \(what)")
    case "voice:start":
      // Someone who joined without the mic turned it on mid-meeting.
      guard voice.inMeeting else {
        return reply(.success(["mic": "off", "echoCancellation": false]))
      }
      // The meeting's floor state stays as the service last set it: resetting it to "thinking"
      // would drop the mic's frames until the next reply (Codex review).
      startVoice(keepPresence: true) { reply(.success($0)) }
    case "media:devices":
      reply(.success(devices()))
    case "media:select":
      // Saved, tried, and kept only if it works: a device the engine can't use goes back to the
      // previous choice, and the window says so instead of showing a choice that isn't in use.
      let output = params.first as? String == "output"
      let uid = params.count > 1 ? params[1] as? String ?? "" : ""
      let before = output ? (voice.outputUID, voice.outputName) : (voice.inputUID, voice.inputName)
      let wasRunning = voice.running
      let name = uid.isEmpty ? "" : Devices.find(uid: uid, input: !output)?.name ?? ""
      if output {
        (voice.outputUID, voice.outputName) = (uid, name)
      } else {
        (voice.inputUID, voice.inputName) = (uid, name)
      }
      let worked = voice.restart() && !(output ? voice.outputRouteFailed : voice.inputRouteFailed)
      guard worked else {
        Log.write("[voice] couldn't switch the \(output ? "speaker" : "microphone") to \(name); keeping the previous one")
        if output {
          (voice.outputUID, voice.outputName) = before
        } else {
          (voice.inputUID, voice.inputName) = before
        }
        voice.restart()
        // A failed start left the mic stopped, so the restart above didn't start it: start the
        // previous device again, as the reply promises (Codex review).
        if wasRunning, !voice.running {
          do { try voice.start() } catch { Log.write("[voice] couldn't restart the previous device: \(error)") }
        }
        var d = devices()
        d["failed"] = output ? "output" : "input"
        return reply(.success(d))
      }
      reply(.success(devices()))
    case "media:preview":
      if params.first as? Bool == true {
        voice.inMeeting = false
        // The preview's meter shows what the mic hears, whatever the last meeting left muted.
        voice.muted = false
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
        // The devices' names even with the mic off, so the speaker picker says the same thing
        // whether or not you'll use the mic.
        reply(.success([
          "mic": "off", "echoCancellation": false,
          "output": voice.outputInUse,
        ]))
      }
    case "media:allow-mic":
      voice.inMeeting = false
      voice.muted = false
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
    case "media:sounds":
      reply(.success(Self.soundsOn))
    case "media:set-sounds":
      let on = params.first as? Bool ?? true
      Self.soundsOn = on
      // Turned on, it plays one, as a sound setting does; never over a meeting in progress.
      if on, !meetingOpen { voice.playCue(.join) }
      reply(.success(on))
    case "media:settings":
      let pane = params.first as? String
      // Dictation's switch is in Keyboard settings; the rest are privacy panes.
      let privacy = ["camera": "Privacy_Camera", "speech": "Privacy_SpeechRecognition"][pane ?? ""] ?? "Privacy_Microphone"
      let target =
        pane == "dictation"
        ? "x-apple.systempreferences:com.apple.Keyboard-Settings.extension"
        : "x-apple.systempreferences:com.apple.preference.security?\(privacy)"
      if let url = URL(string: target) { NSWorkspace.shared.open(url) }
      reply(.success(NSNull()))
    case "media:check-speech":
      // With whisper.cpp in the service, Claude still hears you while Dictation is off.
      // `permission` says what would fix "unavailable" (Codex 12).
      transcriber.check { state in
        let permission = Transcriber.permission
        let onDevice = self.transcriber.onDevice
        guard let service = self.service else {
          return reply(.success(["state": state, "fallback": false, "permission": permission, "onDevice": onDevice]))
        }
        service.call("voice:get", []) { r in
          var whisper = false
          if case .success(let v) = r, let d = v as? [String: Any] { whisper = d["sttReady"] as? Bool ?? false }
          Log.write("[voice] speech check: \(state), whisper fallback \(whisper), permission \(permission), on-device \(onDevice)")
          reply(.success(["state": state, "fallback": whisper, "permission": permission, "onDevice": onDevice]))
        }
      }
    default:
      reply(.failure(Service.Failure(message: "unknown method \(method)")))
    }
  }

  /// The Mac's own folder window, over the app's. Gives the folder's path, or nil for Cancel.
  private func pickFolder(
    title: String, message: String, prompt: String, _ picked: @escaping (String?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.allowsMultipleSelection = false
    panel.canCreateDirectories = false
    panel.title = title
    panel.message = message
    panel.prompt = prompt
    panel.directoryURL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
    let done: (NSApplication.ModalResponse) -> Void = { response in
      picked(response == .OK ? panel.url?.path : nil)
    }
    if let window = NSApp.keyWindow ?? NSApp.mainWindow {
      panel.beginSheetModal(for: window, completionHandler: done)
    } else {
      panel.begin(completionHandler: done)
    }
  }

  /// Everything else goes to the service, with a few shell hand-offs on the way.
  /// Asks where a file the service made should go, and puts a copy there. Automated runs name the
  /// folder (`INLOOP_SAVE_TO`) instead of clicking through the sheet.
  private func saveCopy(
    of path: String, named name: String, title: String,
    reply: @escaping (Result<Any, Error>) -> Void
  ) {
    let save: (URL) -> Void = { url in
      // Copied beside the target first, then swapped in: a failed copy never costs the file
      // already there.
      let fm = FileManager.default
      let staged = url.deletingLastPathComponent()
        .appendingPathComponent(".\(url.lastPathComponent).\(UUID().uuidString).tmp")
      do {
        try fm.copyItem(at: URL(fileURLWithPath: path), to: staged)
        if fm.fileExists(atPath: url.path) {
          _ = try fm.replaceItemAt(url, withItemAt: staged)
        } else {
          try fm.moveItem(at: staged, to: url)
        }
        reply(.success(["saved": url.path]))
      } catch {
        try? fm.removeItem(at: staged)
        reply(.failure(error))
      }
    }
    if let dir = ProcessInfo.processInfo.environment["INLOOP_SAVE_TO"] {
      return save(URL(fileURLWithPath: dir).appendingPathComponent(name))
    }
    let panel = NSSavePanel()
    panel.title = title
    panel.nameFieldStringValue = name
    if let type = UTType(filenameExtension: (name as NSString).pathExtension) {
      panel.allowedContentTypes = [type]
    }
    panel.canCreateDirectories = true
    panel.directoryURL = FileManager.default.urls(for: .desktopDirectory, in: .userDomainMask).first
    let done: (NSApplication.ModalResponse) -> Void = { response in
      guard response == .OK, let url = panel.url else {
        return reply(.success(["cancelled": true]))
      }
      save(url)
    }
    if let window = NSApp.keyWindow ?? NSApp.mainWindow {
      panel.beginSheetModal(for: window, completionHandler: done)
    } else {
      panel.begin(completionHandler: done)
    }
  }

  private func forward(
    _ service: Service, _ method: String, _ params: [Any],
    _ reply: @escaping (Result<Any, Error>) -> Void
  ) {
    switch method {
    case "link:pending":
      rendererReady = true
      reply(.success(pendingLink ?? NSNull()))
      pendingLink = nil
    case "folders:add":
      // Only the picker below shares a folder: the page can't name a path itself (ADR-110).
      reply(.failure(Service.Failure(message: "Choose the folder with Add a folder.")))
    case "folders:choose":
      // The Mac's own folder picker (ADR-110): the path comes from what the person picked here,
      // never from the page or the phone. Nothing picked: null.
      let project = params.first as? String ?? ""
      let via = params.count > 1 ? (params[1] as? String ?? "picker") : "picker"
      // Automated runs name the folder instead of clicking through the picker.
      if let fake = ProcessInfo.processInfo.environment["INLOOP_PICK_FOLDER"] {
        service.call("folders:add", [project, fake, via], done: reply)
        return
      }
      pickFolder(
        title: "Share a folder with Claude",
        message: "Claude will be able to read this folder for this loop. It can’t change anything in it.",
        prompt: "Share with Claude"
      ) { path in
        guard let path else { return reply(.success(NSNull())) }
        service.call("folders:add", [project, path, via], done: reply)
      }
    case "folderstart:pick":
      // Only the picker below names a folder to start from (ADR-146), as for folders:add.
      reply(.failure(Service.Failure(message: "Choose the folder with Start from a folder.")))
    case "folderstart:choose":
      // New loop › Start from a folder (ADR-146). Nothing picked: null. Picking reads nothing.
      if let fake = ProcessInfo.processInfo.environment["INLOOP_PICK_FOLDER"] {
        service.call("folderstart:pick", [fake], done: reply)
        return
      }
      pickFolder(
        title: "Start from a folder",
        message: "Choose a folder of work you already have. You’ll see what Claude will read before it reads anything, and it never changes what’s in there.",
        prompt: "Choose"
      ) { path in
        guard let path else { return reply(.success(NSNull())) }
        service.call("folderstart:pick", [path], done: reply)
      }
    case "recap:save":
      // The recap picture (B31): the service makes it, then a save sheet asks where a copy goes.
      // Saving where the person chose needs no permission prompt (Desktop, Downloads included).
      service.call("recap:make", params) { [weak self] r in
        guard case .success(let made as [String: Any]) = r, let path = made["path"] as? String,
          let name = made["name"] as? String
        else {
          reply(r)
          return
        }
        self?.saveCopy(of: path, named: name, title: "Save the recap picture", reply: reply)
      }
    case "work:send":
      // A copy of the work that opens anywhere (ADR-150): the service makes the file, then the
      // Mac's own share menu sends it, or a save sheet asks where it goes.
      let how = params.count > 2 ? params[2] as? String : nil
      let at = params.count > 3 ? params[3] as? [String: Any] : nil
      service.call("work:copy", Array(params.prefix(2))) { [weak self] r in
        guard case .success(let made as [String: Any]) = r, let path = made["path"] as? String,
          let name = made["name"] as? String
        else {
          reply(r)
          return
        }
        let partial = made["partial"] as? Bool == true
        let done: (Result<Any, Error>) -> Void = { r in
          if partial, case .success(var v as [String: Any]) = r {
            v["partial"] = true
            return reply(.success(v))
          }
          reply(r)
        }
        guard how == "share", ProcessInfo.processInfo.environment["INLOOP_SAVE_TO"] == nil,
          let web = self?.web.view
        else {
          self?.saveCopy(of: path, named: name, title: "Save a copy", reply: done)
          return
        }
        // The web view's points are the page's, from the top left, at its own zoom.
        let n = { (k: String) in (at?[k] as? Double ?? 0) * web.pageZoom }
        let rect = NSRect(x: n("x"), y: n("y"), width: max(n("width"), 1), height: max(n("height"), 1))
        NSSharingServicePicker(items: [URL(fileURLWithPath: path)])
          .show(relativeTo: rect, of: web, preferredEdge: .maxY)
        done(.success(["shared": true]))
      }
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
    case "meeting:start", "meeting:takeover":
      // Joining without the mic (#25): it isn't started at all, so nothing is captured or asked.
      // Taking over a meeting from the phone (ADR-040) joins it here the same way: (talk).
      let talkAt = method == "meeting:takeover" ? 0 : 2
      let talk = params.count > talkAt ? (params[talkAt] as? Bool ?? true) : true
      service.call(method, params) { [weak self] r in
        if case .success = r {
          self?.meetingOpen = true
          self?.leftSoundPlayed = false
          self?.voice.questionPending = false
          self?.voice.answerWanted = false
          // The joining sound once the audio is set up: starting the mic restarts the engine,
          // which would cut a sound already playing.
          if talk {
            self?.startVoice { _ in
              // Not if the meeting ended or the page went while the mic was being asked for:
              // both clean-ups take the voice out of the meeting (Codex review).
              guard let self, self.meetingOpen, self.voice.inMeeting else { return }
              self.sound(.join)
            }
          } else {
            self?.joinWithoutMic()
            self?.sound(.join)
          }
          // The meeting is on: its reminder, and any "Claude is ready", are now stale.
          if method == "meeting:start", let p = params.first as? String {
            self?.clearNotices(project: p)
          }
        }
        reply(r)
      }
    case "meeting:leave":
      soundLeaving()
      service.call(method, params, done: reply)
    case "tts:stop", "meeting:go":
      // Stop the sound here and now, before the service's round trip comes back to stop it (#36).
      voice.stopSpeaking()
      service.call(method, params, done: reply)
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

  private func startVoice(
    keepPresence: Bool = false, _ done: @escaping ([String: Any]) -> Void = { _ in }
  ) {
    voice.inMeeting = true
    if !keepPresence { voice.presence = "thinking" }
    if let fake = ProcessInfo.processInfo.environment["INLOOP_FAKE_MIC"] {
      // Tests: a WAV through the same detector, the first time the floor opens (see `event`).
      // Several, separated by ":", play one per turn: a sentence, then a short answer to the
      // card it brings up, say.
      voice.stop()
      let status: [String: Any] = ["type": "audio", "mic": "on", "echoCancellation": false, "input": "Test recording"]
      web.send(event: status)
      fakeSamples = fake.split(separator: ":").compactMap {
        Voice.loadSamples(URL(fileURLWithPath: String($0))).map { $0 + [Float](repeating: 0, count: 16000 * 2) }
      }
      return done(status)
    }
    // The voice reports its own status to the window (`Voice.status`) as it starts or fails.
    startMic(done)
  }

  /// In a meeting with the mic off: the pre-join preview stops and nothing is captured.
  private func joinWithoutMic() {
    micRequest += 1
    voice.stop()
    voice.inMeeting = true
    voice.presence = "thinking"
    web.send(event: ["type": "audio", "mic": "off", "echoCancellation": false])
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
      if ok, Transcriber.launchedFromTerminal {
        Log.write("[voice] started from a terminal: not asking for speech recognition (macOS would kill the app); open it with `open` to try real speech")
      }
      // Speech recognition is asked right after the microphone, in the same explained moment.
      if ok, Transcriber.permission == "prompt", !Transcriber.launchedFromTerminal {
        Transcriber.requestAccess { [weak self] granted in
          Log.write("[voice] speech recognition: \(granted)")
          // The window's readiness depends on it: let it look again.
          self?.devicesChanged("permission")
        }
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
          "input": self.voice.inputInUse, "output": self.voice.outputInUse,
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

  /// Dev measurement (INLOOP_CUE_TEST, ADR-075): with the mic open and the floor open (the most
  /// sensitive the detector gets), plays each of the call's sounds through the speakers and logs
  /// what the mic heard and whether it took any of it for speech. Then asks the speech recognizer
  /// (the one the iPhone's barge-in hangs on) what words it hears in each sound. With
  /// INLOOP_FAKE_MIC, a recording of a person follows the last sound at once: it must still be
  /// heard. Nobody should talk.
  private func cueTest() {
    voice.inMeeting = false
    voice.presence = "listening"
    startMic { [weak self] status in
      guard let self else { return }
      Log.write("[cue-test] mic: \(status), guard \(self.voice.cueGuard ? "on" : "off")")
      var person = false
      self.voice.onSpeechStart = { _ in
        Log.write("[cue-test] speech started\(person ? " (the person)" : "")")
      }
      let cues = CallCue.allCases
      for (i, cue) in cues.enumerated() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 2 + Double(i) * 2) { self.voice.playCue(cue) }
      }
      let after = 2 + Double(cues.count) * 2
      let recording = ProcessInfo.processInfo.environment["INLOOP_FAKE_MIC"].flatMap {
        Voice.loadSamples(URL(fileURLWithPath: String($0.split(separator: ":")[0])))
      }
      // Speech that started while a sound (or its tail) played, before the person's recording.
      var started = 0
      DispatchQueue.main.asyncAfter(deadline: .now() + after - 0.05) {
        self.voice.speechStartsDuringSounds { started = $0 }
      }
      if let recording {
        DispatchQueue.main.asyncAfter(deadline: .now() + after) {
          person = true
          Log.write("[cue-test] a person starts talking as the card sound plays")
          self.voice.playCue(.card)
          self.voice.feedFake(recording + [Float](repeating: 0, count: 16000 * 2))
        }
        // A quick short answer to the card that just landed: its first 0.4 s of voice, said
        // 0.15 s into the sound. It must still be a turn (a card waits, so 190 ms is enough).
        DispatchQueue.main.asyncAfter(deadline: .now() + after + 4) {
          let start = max(0, (recording.firstIndex { abs($0) > 0.05 } ?? 0) - 800)
          let yes = Array(recording[start..<min(recording.count, start + 6400)])
          self.voice.questionPending = true
          Log.write("[cue-test] a quick 0.4 s answer, 0.15 s into the card sound")
          self.voice.playCue(.card)
          self.voice.feedFake([Float](repeating: 0, count: 2400) + yes + [Float](repeating: 0, count: 16000 * 2))
        }
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + after + (recording == nil ? 1 : 8)) {
        Log.write("[cue-test] speech starts during the sounds: \(started) (want 0)")
        var left = cues.count
        for cue in cues {
          self.transcriber.transcribe(Voice.cueAtMic(cue, gain: 4)) { r in
            switch r {
            case .success(let text): Log.write("[cue-test] recognizer heard in \(cue.rawValue): \"\(text)\" (want nothing)")
            case .failure(let e): Log.write("[cue-test] recognizer on \(cue.rawValue) failed: \(e.localizedDescription)")
            }
            left -= 1
            if left == 0 {
              Log.write("[cue-test] done")
              DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { NSApp.terminate(nil) }
            }
          }
        }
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
      // A choice the engine couldn't take shows as the default it fell back to.
      "inputs": list(true), "outputs": list(false),
      "input": voice.inputRouteFailed ? "" : voice.inputUID,
      "output": voice.outputRouteFailed ? "" : voice.outputUID,
      // Which device is the system's default, so each is listed once with the default marked,
      // and the saved names, so a gone device can be named (Codex 15).
      "inputDefault": Devices.defaultUID(input: true), "outputDefault": Devices.defaultUID(input: false),
      "inputName": voice.inputName, "outputName": voice.outputName,
    ]
  }

  /// Tells the window that devices or permissions may have changed. Several CoreAudio changes
  /// arrive together when a headset connects, so they're gathered into one event.
  private var devicesChangePending = false
  private func devicesChanged(_ reason: String) {
    guard !devicesChangePending else { return }
    devicesChangePending = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
      guard let self else { return }
      self.devicesChangePending = false
      self.web.send(event: ["type": "devices-changed", "reason": reason])
    }
  }

  // ── events from the service ───────────────────────────────────────────────────────────────

  private func event(_ e: [String: Any]) {
    web.send(event: e)
    switch e["type"] as? String {
    case "ask":
      // A card waiting for an answer: a short spoken reply counts as a turn (Codex 17).
      voice.questionPending = true
      if meetingOpen, (e["ask"] as? [String: Any])?["kind"] as? String != "rate" { sound(.card) }
    case "answered":
      voice.questionPending = false
      voice.answerWanted = false
      // Decided or confirmed; a skipped card goes quietly.
      if meetingOpen, let text = e["text"] as? String, !text.isEmpty, text != "Skipped" { sound(.decided) }
    case "presence":
      voice.presence = e["presence"] as? String ?? "thinking"
      voice.answerWanted = voice.presence == "listening" && (e["question"] as? Bool ?? false)
      if voice.presence == "listening", !fakeSamples.isEmpty {
        voice.feedFake(fakeSamples.removeFirst())
      }
    case "hears":
      // The loop's own words for the recognizer (B23): used from the next thing it hears.
      transcriber.hints = (e["words"] as? [Any] ?? []).compactMap { $0 as? String }
    case "stage" where status != .meeting:
      status = .meeting
    case "meeting-ended":
      soundLeaving()
      transcriber.hints = []
      meetingOpen = false
      micRequest += 1
      voice.questionPending = false
      voice.answerWanted = false
      voice.inMeeting = false
      let goodbye = leftSoundEnds.timeIntervalSinceNow
      if goodbye > 0 {
        // The audio stops once the leaving sound has played, unless something started it again.
        let request = micRequest
        DispatchQueue.main.asyncAfter(deadline: .now() + goodbye) { [weak self] in
          guard let self, self.micRequest == request, !self.meetingOpen else { return }
          self.voice.stop()
        }
      } else {
        voice.stop()
      }
      // A meeting the host failed out of starts no build.
      status = e["failed"] == nil ? .building : .idle
    case "error":
      // The service's only `error` event: the meeting stopped without ending normally.
      let wasOpen = meetingOpen
      meetingOpen = false
      micRequest += 1
      voice.questionPending = false
      voice.answerWanted = false
      // Nothing is listening for the person any more, so the mic and Claude's voice stop too;
      // and the menu bar mustn't say "In a meeting" for good (that also blocked account changes).
      if wasOpen {
        voice.inMeeting = false
        voice.stopSpeaking()
        voice.stop()
      }
      if status == .meeting { status = .idle }
    case "build":
      // A build that starts by itself (picked up after a restart, or Try again) shows as building.
      // Which loops are building, so a restart waiting on "nothing running" waits for all of them.
      if let project = e["project"] as? String, let st = e["status"] as? String {
        if st == "started" || st == "progress" { building.insert(project) }
        if st == "done" || st == "failed" || st == "paused" {
          building.remove(project)
          applyPendingRestart()
        }
      }
      if e["status"] as? String == "started", !meetingOpen, status != .meeting { status = .building }
      if e["status"] as? String == "done" || e["status"] as? String == "failed" {
        // Another project's build finishing doesn't make a meeting in progress "ready".
        // Nor does it end another loop's build, which keeps the Mac awake and asks before quitting.
        if !meetingOpen {
          status = !building.isEmpty ? .building : e["status"] as? String == "done" ? .ready : .idle
        }
        // The service decides whether it earns a notification (notices.ts, the nudge limit).
        if let notice = e["notice"] as? [String: Any] { post(notice, category: "build") }
        syncReminders()
      }
    case "jobs-filed":
      // Claude finished what a meeting handed it after the meeting ended (ADR-093): one notice
      // per meeting, decided by the service.
      if let notice = e["notice"] as? [String: Any] { post(notice, category: "build") }
    case "shared":
      // A shared loop's news from another Mac (ADR-091): the service decides whether it earns a
      // notification, as it does for a build.
      if let notice = e["notice"] as? [String: Any] { post(notice, category: "build") }
      syncReminders()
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
