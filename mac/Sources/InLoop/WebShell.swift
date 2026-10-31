import AppKit
import UniformTypeIdentifiers
import WebKit

/// Serves the built React window (`out/renderer`) as `inloop-app://app/…`. A custom scheme
/// instead of file:// so module scripts load, and so nothing outside that folder is reachable.
final class SchemeHandler: NSObject, WKURLSchemeHandler {
  let root: URL
  init(root: URL) { self.root = root.standardizedFileURL }

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    var path = task.request.url?.path ?? "/"
    if path.isEmpty || path == "/" { path = "/index.html" }
    let file = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
    guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
      task.didFailWithError(URLError(.fileDoesNotExist))
      return
    }
    let mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    let response = HTTPURLResponse(
      url: task.request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
      headerFields: ["Content-Type": mime, "Cache-Control": "no-store"])!
    task.didReceive(response)
    task.didReceive(data)
    task.didFinish()
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// `window.inloop` for the React app, implemented over `webkit.messageHandlers`. Same contract
/// as Electron's preload (src/app/shared/ipc.ts), plus `nativeVoice`, which tells the window
/// not to run its own microphone.
let bridgeScript = """
(() => {
  let n = 0;
  const waiting = new Map();
  const listeners = new Set();
  const post = (m) => window.webkit.messageHandlers.inloop.postMessage(m);
  const call = (method, ...params) => new Promise((resolve, reject) => {
    const id = ++n;
    waiting.set(id, { resolve, reject });
    post({ id, method, params: params.map((p) => (p === undefined ? null : p)) });
  });
  window.__inloopResolve = (id, ok, value) => {
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    ok ? w.resolve(value) : w.reject(new Error(value));
  };
  window.__inloopEvent = (e) => { for (const l of listeners) l(e); };
  const b64 = (buf) => {
    const u = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  };
  window.inloop = {
    listProjects: () => call('projects:list'),
    createProject: (name, opts) => call('projects:create', name, opts),
    starters: () => call('projects:starters'),
    workList: (p) => call('work:list', p),
    workPreview: (p, on) => call('work:preview', p, on),
    workNote: (p, t, a) => call('work:note', p, t, a),
    workExports: (p) => call('work:exports', p),
    workExport: (p, path) => call('work:export', p, path),
    connectors: (refresh) => call('connectors:list', refresh ?? false),
    getAboutMe: () => call('brain:get'),
    getMe: () => call('me:get'),
    setAboutMe: (text) => call('brain:set', text),
    getVoice: () => call('voice:get'),
    setVoice: (v) => call('voice:set', v),
    previewClaudeVoice: (id) => call('voice:preview', id),
    startMeeting: (p, b) => call('meeting:start', p, b),
    addToCalendar: (p, m, w) => call('calendar:add', p, m, w),
    pendingLink: () => call('link:pending'),
    calendar: (from, days) => call('projects:calendar', from, days),
    say: (t, target) => call('meeting:say', t, target),
    setSpeaking: (on) => call('meeting:speaking', on),
    playLine: (t) => call('meeting:play', t),
    audio: (wav, target) => call('meeting:audio', { base64: b64(wav) }, target),
    answer: (a) => call('meeting:answer', a),
    leave: () => call('meeting:leave'),
    stopSpeaking: () => call('tts:stop'),
    traceRuns: (p) => call('trace:runs', p),
    traceRun: (p, r) => call('trace:run', p, r),
    traceWhy: (p, r) => call('trace:why', p, r),
    rateRun: (p, r, s, note) => call('trace:rate', p, r, s, note),
    promoteRun: (p, r, name) => call('trace:promote', p, r, name),
    fakeMic: async () => null,
    nativeVoice: {
      hold: (down) => post({ id: 0, method: 'voice:hold', params: [down] }),
      setTarget: (sel) => post({ id: 0, method: 'voice:target', params: [sel ?? null] }),
    },
    joinInfo: (p, m) => call('join:info', p, m),
    app: {
      checks: () => call('app:checks'),
      installTools: () => call('app:install-tools'),
    },
    account: {
      status: () => call('account:status'),
      setKey: (key) => call('account:set-key', key),
      chooseLogin: () => call('account:use-login'),
      forgetKey: () => call('account:forget-key'),
      openKeyPage: () => call('account:get-key-page'),
    },
    media: {
      devices: () => call('media:devices'),
      select: (kind, id) => call('media:select', kind, id),
      preview: (on) => call('media:preview', on),
      testSpeaker: () => call('media:test-speaker'),
      setMuted: (m) => call('media:muted', m),
      openSettings: (pane) => call('media:settings', pane),
      checkSpeech: () => call('media:check-speech'),
      allowMic: () => call('media:allow-mic'),
      voices: () => call('media:voices'),
      selectVoice: (id) => call('media:voice', id),
      previewVoice: (id) => call('media:preview-voice', id),
      openVoiceSettings: () => call('media:voice-settings'),
    },
    onEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
})();
"""

final class WebShell: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
  let view: ChromeWebView
  /// Calls from the window: (method, params, reply). Reply with a JSON-able value or an error.
  var onCall: ((String, [Any], @escaping (Result<Any, Error>) -> Void) -> Void)?

  init(renderer: URL) {
    let config = WKWebViewConfiguration()
    // Automated runs (the debug hook) get a throwaway store, so a test that skips onboarding or
    // changes a setting can't change what the person sees in their own copy of the app.
    if ProcessInfo.processInfo.environment["INLOOP_DEBUG_DIR"] != nil {
      config.websiteDataStore = .nonPersistent()
    }
    config.setURLSchemeHandler(SchemeHandler(root: renderer), forURLScheme: "inloop-app")
    config.userContentController.addUserScript(
      WKUserScript(source: bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    config.mediaTypesRequiringUserActionForPlayback = []
    view = ChromeWebView(frame: .zero, configuration: config)
    view.setValue(false, forKey: "drawsBackground")
    // An app window, not a page: no pinch-zoom of the whole interface.
    view.allowsMagnification = false
    view.allowsBackForwardNavigationGestures = false
    super.init()
    // Only the app's own page gets the bridge's replies (forMainFrameOnly above covers the rest).
    config.userContentController.add(self, name: "inloop")
    // Where the window can be dragged from (window-chrome.ts).
    config.userContentController.add(self, name: "chrome")
    view.navigationDelegate = self
    view.uiDelegate = self
    view.onWindow = { [weak self] window in self?.watch(window) }
    if ProcessInfo.processInfo.environment["INLOOP_INSPECT"] == "1" {
      view.isInspectable = true
      view.debugMenus = true
    }
    view.load(URLRequest(url: URL(string: "inloop-app://app/index.html")!))
  }

  func send(event: [String: Any]) {
    guard let json = Self.json(event) else { return }
    view.evaluateJavaScript("window.__inloopEvent && window.__inloopEvent(\(json))")
  }

  func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
    // The bridge is for the app page only, never the previewed site in its iframe.
    guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "inloop-app",
      let body = message.body as? [String: Any]
    else { return }
    if message.name == "chrome" {
      let rects = { (key: String) -> [CGRect] in
        (body[key] as? [[NSNumber]] ?? []).compactMap { r in
          r.count == 4
            ? CGRect(x: r[0].doubleValue, y: r[1].doubleValue, width: r[2].doubleValue, height: r[3].doubleValue)
            : nil
        }
      }
      view.setRegions(drag: rects("drag"), holes: rects("holes"))
      return
    }
    guard let method = body["method"] as? String else { return }
    let id = body["id"] as? Int ?? 0
    let params = body["params"] as? [Any] ?? []
    onCall?(method, params) { [weak self] result in
      guard id != 0, let self else { return }
      let js: String
      switch result {
      case .success(let value):
        js = "window.__inloopResolve(\(id), true, \(Self.json(value) ?? "null"))"
      case .failure(let err):
        js = "window.__inloopResolve(\(id), false, \(Self.json(err.localizedDescription) ?? "\"error\""))"
      }
      DispatchQueue.main.async { self.view.evaluateJavaScript(js) }
    }
  }

  // ── the window around the page ──────────────────────────────────────────────────────────

  private var watched: [NSObjectProtocol] = []

  /// Keeps the page told about the window: the title bar's height (the strip that drags it),
  /// and full screen, where the traffic lights go away and so does the room kept for them.
  private func watch(_ window: NSWindow) {
    for o in watched { NotificationCenter.default.removeObserver(o) }
    let center = NotificationCenter.default
    watched = [
      center.addObserver(forName: NSWindow.willEnterFullScreenNotification, object: window, queue: .main) {
        [weak self] _ in self?.sendChrome(fullScreen: true)
      },
      center.addObserver(forName: NSWindow.willExitFullScreenNotification, object: window, queue: .main) {
        [weak self] _ in self?.sendChrome(fullScreen: false)
      },
      // The title bar's height can only be measured once the window is out of full screen.
      center.addObserver(forName: NSWindow.didExitFullScreenNotification, object: window, queue: .main) {
        [weak self] _ in self?.sendChrome()
      },
    ]
    sendChrome()
  }

  private func sendChrome(fullScreen: Bool? = nil) {
    guard let window = view.window else { return }
    let full = fullScreen ?? window.styleMask.contains(.fullScreen)
    // Measured outside full screen: entering it, the frame changes after this notification.
    let strip = full ? 0 : window.titleBarHeight
    view.evaluateJavaScript(
      """
      window.__inloopChrome = { strip: \(strip) };
      document.documentElement.toggleAttribute('data-fullscreen', \(full));
      window.dispatchEvent(new Event('inloop-chrome'));
      """)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { sendChrome() }

  // The window only ever shows the app; the preview's links open in the browser.
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let url = action.request.url
    if action.targetFrame?.isMainFrame == true, url?.scheme != "inloop-app" {
      if let url, ["http", "https"].contains(url.scheme) { NSWorkspace.shared.open(url) }
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  /// The camera, for the local self-view only, and only for the app's own page. The microphone
  /// is never the web view's: the shell captures audio itself.
  func webView(
    _ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) {
    decisionHandler(
      frame.isMainFrame && origin.protocol == "inloop-app" && type == .camera ? .grant : .deny)
  }

  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = action.request.url, ["http", "https"].contains(url.scheme) {
      NSWorkspace.shared.open(url)
    }
    return nil
  }

  static func json(_ value: Any) -> String? {
    if value is NSNull { return "null" }
    guard JSONSerialization.isValidJSONObject([value]),
      let data = try? JSONSerialization.data(withJSONObject: [value]),
      let s = String(data: data, encoding: .utf8)
    else { return nil }
    return String(s.dropFirst().dropLast())  // unwrap the array
  }
}
