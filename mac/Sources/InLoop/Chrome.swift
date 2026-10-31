import AppKit
import WebKit

/// The window's web view, with the parts of a Mac window that a web page can't provide itself.
///
/// Dragging: the page fills the window, title bar included, and WKWebView ignores
/// `-webkit-app-region`. So the page reports where the window can be dragged from (the strip
/// along the top and headers marked `data-drag-region`, minus anything clickable; see
/// src/app/shared/window-regions.ts) whenever its layout changes, and the mouse-down is
/// hit-tested here, before WebKit sees it. `performDrag(with:)` needs that original mouse-down
/// event, which is why the decision can't wait for a round trip to the page.
final class ChromeWebView: WKWebView {
  /// In points from the view's top-left corner, as the page reported them.
  private var dragRects: [CGRect] = []
  private var holes: [CGRect] = []
  /// Keep Reload and Inspect Element in context menus (INLOOP_INSPECT=1).
  var debugMenus = false
  /// Called when the view is put in a window (and when that window changes).
  var onWindow: ((NSWindow) -> Void)?

  func setRegions(drag: [CGRect], holes: [CGRect]) {
    dragRects = drag
    self.holes = holes
  }

  /// Whether a mouse-down here moves the window rather than reaching the page.
  func movesWindow(_ event: NSEvent) -> Bool {
    guard let window, !window.styleMask.contains(.fullScreen), event.type == .leftMouseDown
    else { return false }
    let p = convert(event.locationInWindow, from: nil)
    let point = CGPoint(x: p.x, y: isFlipped ? p.y : bounds.height - p.y)
    return dragRects.contains { $0.contains(point) } && !holes.contains { $0.contains(point) }
  }

  override func mouseDown(with event: NSEvent) {
    guard movesWindow(event), let window else { return super.mouseDown(with: event) }
    if event.clickCount == 2 {
      window.titleBarDoubleClick()
    } else {
      window.performDrag(with: event)
    }
  }

  /// A drag on an inactive window's title bar moves it straight away, like any Mac window.
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
    if let event, movesWindow(event) { return true }
    return super.acceptsFirstMouse(for: event)
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if let window { onWindow?(window) }
  }

  /// Context menus keep what works on text and links (Copy, Paste, Look Up, Copy Link…) and
  /// lose the browser's own items, which make no sense in an app window.
  override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
    super.willOpenMenu(menu, with: event)
    if debugMenus { return }
    for item in menu.items where Self.browserItems.contains(item.identifier?.rawValue ?? "") {
      menu.removeItem(item)
    }
    // Tidy the separators left behind; an empty menu doesn't open at all.
    var previousWasSeparator = true
    for item in menu.items {
      if item.isSeparatorItem && previousWasSeparator { menu.removeItem(item) } else {
        previousWasSeparator = item.isSeparatorItem
      }
    }
    if let last = menu.items.last, last.isSeparatorItem { menu.removeItem(last) }
    if ProcessInfo.processInfo.environment["INLOOP_DEBUG_DIR"] != nil {
      Log.write("[window] context menu: \(menu.items.map { $0.isSeparatorItem ? "—" : $0.title })")
    }
  }

  static let browserItems: Set<String> = [
    "WKMenuItemIdentifierReload",
    "WKMenuItemIdentifierInspectElement",
    "WKMenuItemIdentifierGoBack",
    "WKMenuItemIdentifierGoForward",
    "WKMenuItemIdentifierOpenLinkInNewWindow",
    "WKMenuItemIdentifierDownloadLinkedFile",
    "WKMenuItemIdentifierOpenImageInNewWindow",
    "WKMenuItemIdentifierDownloadImage",
    "WKMenuItemIdentifierOpenFrameInNewWindow",
    "WKMenuItemIdentifierOpenMediaInNewWindow",
    "WKMenuItemIdentifierDownloadMedia",
    "WKMenuItemIdentifierCopyMediaLink",
    "WKMenuItemIdentifierShowHideMediaControls",
    "WKMenuItemIdentifierShowHideMediaStats",
    "WKMenuItemIdentifierToggleFullScreen",
    "WKMenuItemIdentifierToggleEnhancedFullScreen",
    "WKMenuItemIdentifierToggleVideoViewer",
    "WKMenuItemIdentifierPlayPause",
    "WKMenuItemIdentifierMute",
    "WKMenuItemIdentifierLoop",
    "WKMenuItemIdentifierPictureInPicture",
    "WKMenuItemIdentifierRevealImage",
    "WKMenuItemIdentifierAddHighlightToCurrentQuickNote",
    "WKMenuItemIdentifierAddHighlightToNewQuickNote",
  ]
}

extension NSWindow {
  /// The title bar's height: where the traffic lights are, and the strip that drags the window.
  var titleBarHeight: CGFloat {
    styleMask.contains(.fullScreen) ? 0 : max(0, frame.height - contentLayoutRect.height)
  }

  /// What double-clicking a title bar does, as set in System Settings → Desktop & Dock.
  func titleBarDoubleClick() {
    switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
    case "Minimize":
      performMiniaturize(nil)
    case "None":
      break
    default:
      // "Fill" and "Maximize" (Zoom), and the default when it's never been set. A web view has
      // no natural size, so zooming fills the screen, and a second double-click puts it back.
      performZoom(nil)
    }
  }
}
