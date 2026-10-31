# 035: Dragging the window from the page's headers

- **Status:** accepted
- **Date:** 2026-10-30

## Context
The owner, 2026-10-30: "does the app have a 'header'? I can't drag it like i expect from other apps. ensure it follows all standard app practices and expectations".

The Mac window is SwiftUI's `.hiddenTitleBar` with a WKWebView filling all of it (ADR-013), so the title bar strip is web content and WebKit takes every click in it. WKWebView ignores `-webkit-app-region`, which is how the Electron build marks its draggable headers. `NSWindow.performDrag(with:)` starts a real window drag (with snapping, tiling at the screen's edges, and the Spaces bar), but it needs the original mouse-down event, so the decision has to be made in the shell, synchronously, before WebKit sees the click.

## Options
1. **The page asks the shell to drag** (a `mousedown` listener posts a message; the shell calls `performDrag` with `NSApp.currentEvent`). Tauri's approach. The message arrives after the mouse-down has been handled, often after the mouse has moved or been released, so drags start late or not at all.
2. **A native transparent strip over the top of the window** that drags, and forwards clicks on buttons beneath it to the web view. Forwarding synthetic events into WKWebView is fragile (hover, focus, double-clicks, the stage's iframe), and the strip would still need to know where the buttons are.
3. **The page reports its drag regions ahead of time; a WKWebView subclass hit-tests mouse-downs against them.** The page sends rectangles whenever its layout changes (a throttled `MutationObserver`, resize, scroll); `mouseDown` checks the point and either calls `performDrag(with:)` with the real event or passes it to WebKit. This is how Electron implements `-webkit-app-region` on macOS.
4. **Make the top strip native** (a real title bar or toolbar above the web view). Costs the edge-to-edge look every screen is designed around, and headers taller than the title bar (the meeting's, the trace viewer's, the Work bar) still couldn't drag.

## Choice
3. The model is in `src/app/shared/window-regions.ts`: the strip along the top (as tall as the title bar, which the shell reports) and every element marked `data-drag-region` move the window, minus anything clickable on top (buttons, links, fields, selects, the stage's iframe, radio and checkbox labels, `data-no-drag`), and minus anything covered by something else (a sheet's backdrop, the trace viewer). `window-chrome.ts` measures and sends; `Chrome.swift` hit-tests. A double-click does what System Settings says (`AppleActionOnDoubleClick`: Minimize, nothing, or Zoom/Fill). Electron gets the same regions from CSS (`window.css`).

## Why
- The drag is the system's own, so it behaves like any Mac window's, including dragging an inactive window (`acceptsFirstMouse`) and tiling at the screen's edges. Checked with scripted real mouse input on home, the Work view, the trace viewer, pre-join and the meeting.
- Renderer changes are one attribute per header; nothing in the layout moved.
- Regions can lag a layout change by up to ~100 ms (the throttle). A click in that window could land on the old layout: the worst case is a drag where a button just appeared, or a click where a header just was.
- Revisit if WebKit gains `-webkit-app-region` (or `app-region`) support on macOS, which would make the reporting unnecessary.
