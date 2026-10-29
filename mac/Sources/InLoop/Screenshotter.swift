import AppKit
import WebKit

/// Screenshots of the project's site for the builder and the "what changed" opening, taken by
/// an offscreen WebKit view, so the packaged app needs no separate Chromium (ADR-015). Like the
/// Playwright path, the page may load only its own loopback server: everything else is blocked.
final class Screenshotter: NSObject, WKNavigationDelegate {
  struct Request {
    let url: URL
    let width: CGFloat
    let height: CGFloat
    let fullPage: Bool
    let maxHeight: CGFloat
    let selector: String?
  }

  private var queue: [(Request, (Result<Data, Error>) -> Void)] = []
  private var busy = false
  private var window: NSWindow?
  private var view: WKWebView?
  private var loaded: ((Error?) -> Void)?
  private var rules: WKContentRuleList?

  struct Failure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
  }

  func take(_ req: Request, done: @escaping (Result<Data, Error>) -> Void) {
    queue.append((req, done))
    next()
  }

  private func next() {
    guard !busy, !queue.isEmpty else { return }
    busy = true
    let (req, done) = queue.removeFirst()
    let finish: (Result<Data, Error>) -> Void = { [weak self] r in
      done(r)
      self?.busy = false
      self?.next()
    }
    prepare { [weak self] in self?.shoot(req, finish) }
  }

  /// Blocks every load except the loopback site server.
  private func prepare(_ then: @escaping () -> Void) {
    if view != nil { return then() }
    let json = """
      [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
       {"trigger":{"url-filter":"^http://127\\\\.0\\\\.0\\\\.1:[0-9]+/"},"action":{"type":"ignore-previous-rules"}}]
      """
    WKContentRuleListStore.default().compileContentRuleList(
      forIdentifier: "inloop-screenshots", encodedContentRuleList: json
    ) { [weak self] list, err in
      guard let self else { return }
      if let err { Log.write("[shots] rule list failed: \(err)") }
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .nonPersistent()
      if let list { config.userContentController.add(list) }
      self.rules = list
      let v = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800), configuration: config)
      v.navigationDelegate = self
      // WebKit only paints views that are in a window; this one sits far off screen.
      let w = NSWindow(
        contentRect: NSRect(x: -20000, y: -20000, width: 1280, height: 800),
        styleMask: [.borderless], backing: .buffered, defer: false)
      w.contentView = v
      w.isReleasedWhenClosed = false
      w.orderFrontRegardless()
      self.window = w
      self.view = v
      then()
    }
  }

  private func shoot(_ req: Request, _ done: @escaping (Result<Data, Error>) -> Void) {
    guard let view, let window, req.url.host == "127.0.0.1", req.url.scheme == "http" else {
      return done(.failure(Failure(message: "only the local site can be screenshotted")))
    }
    resize(window, view, width: req.width, height: req.height)
    loaded = { [weak self] err in
      guard let self else { return }
      if let err { return done(.failure(err)) }
      // Let fonts and layout settle, then measure.
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
        view.evaluateJavaScript("document.documentElement.scrollHeight") { h, _ in
          let full = min(CGFloat((h as? Double) ?? Double(req.height)), req.maxHeight)
          if req.fullPage || req.selector != nil {
            self.resize(window, view, width: req.width, height: max(full, req.height))
          }
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            self.rect(for: req, view: view, pageHeight: max(full, req.height)) { rect in
              guard let rect else {
                return done(.failure(Failure(message: "nothing matches \(req.selector ?? "")")))
              }
              let cfg = WKSnapshotConfiguration()
              cfg.rect = rect
              cfg.snapshotWidth = NSNumber(value: Double(rect.width))  // 1x, like Playwright
              view.takeSnapshot(with: cfg) { image, err in
                guard let image, let tiff = image.tiffRepresentation,
                  let rep = NSBitmapImageRep(data: tiff),
                  let png = rep.representation(using: .png, properties: [:])
                else {
                  return done(.failure(err ?? Failure(message: "snapshot failed")))
                }
                done(.success(png))
              }
            }
          }
        }
      }
    }
    view.load(URLRequest(url: req.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
  }

  private func rect(
    for req: Request, view: WKWebView, pageHeight: CGFloat, _ done: @escaping (CGRect?) -> Void
  ) {
    guard let sel = req.selector else {
      return done(CGRect(x: 0, y: 0, width: req.width, height: req.fullPage ? pageHeight : req.height))
    }
    let js = """
      (() => { const el = document.querySelector(\(WebShell.json(sel) ?? "''"));
        if (!el) return null; const r = el.getBoundingClientRect();
        return [r.left + scrollX, r.top + scrollY, r.width, r.height]; })()
      """
    view.evaluateJavaScript(js) { v, _ in
      guard let a = v as? [Double], a.count == 4, a[2] > 0, a[3] > 0 else { return done(nil) }
      done(CGRect(x: a[0], y: a[1], width: a[2], height: min(a[3], req.maxHeight)))
    }
  }

  private func resize(_ w: NSWindow, _ v: WKWebView, width: CGFloat, height: CGFloat) {
    w.setContentSize(NSSize(width: width, height: height))
    v.frame = NSRect(x: 0, y: 0, width: width, height: height)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    loaded?(nil)
    loaded = nil
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    loaded?(error)
    loaded = nil
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error
  ) {
    loaded?(error)
    loaded = nil
  }
}
