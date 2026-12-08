// Which file an element comes from, read in the page's own world (a dev build keeps this on the
// element where the extension's isolated world can't see it). The panel runs `findSource` with
// chrome.scripting in world MAIN, on the one element the picker marked with data-loop-probe, right
// after a pin is placed. It must stay self-contained: Chrome sends the function's text, not its
// module, so it can't call anything outside itself.
//
// What it reads, best first:
// - a `data-source`, `data-inspector-*` or `data-v-inspector` attribute some build plugins add;
// - React 16 to 18 dev builds: the fiber's `_debugSource` (file, line, column);
// - React 19 dev builds: the fiber's `_debugStack`, mapped back to the original file and line
//   through the module's source map (same origin only). Next.js frames the page can't map itself
//   (a server component's, in a server chunk under .next/, and anything webpack-internal) go to
//   the dev server's own /__nextjs_original-stack-frames, the endpoint Next's error overlay uses;
// - Vue 3 dev builds: the component's `__file` (file, no line);
// and the names of the components around it. Production builds have none of this, so the pin
// goes without, as before.

export async function findSource(probe) {
  const el = document.querySelector(`[data-loop-probe="${CSS.escape(String(probe))}"]`);
  if (!el) return null;
  el.removeAttribute('data-loop-probe');

  const LIBRARY =
    /\/node_modules\/|\/\.vite\/deps\/|react-dom|react_jsx|jsx-dev-runtime|\/next\/dist\/|\/\.next\/|\[externals\]/;
  const shorten = (file) =>
    String(file)
      .replace(/^webpack:\/\/[^/]*\//, '')
      .replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, '')
      .replace(/^turbopack:\/\/\/\[project\]\//, '')
      .replace(/^\[project\]\//, '')
      .replace(/^file:\/\//, '')
      .replace(/^\.\//, '')
      // A module's version query (`?t=…`, `?6`) isn't part of the file's name.
      .replace(/\?[^/]*$/, '');

  // --- Attributes some build plugins write ------------------------------------------------------
  function fromAttributes() {
    const tagged = el.closest('[data-source],[data-inspector-relative-path],[data-v-inspector]');
    if (!tagged) return null;
    const v = tagged.getAttribute('data-v-inspector') || tagged.getAttribute('data-source');
    if (v) {
      const match = /^(.+?)(?::(\d+))?(?::(\d+))?$/.exec(v.trim());
      // `data-source` is a common name for other things ("twitter"); only a path with a file
      // extension counts.
      if (match && /\.[a-z0-9]+$/i.test(match[1])) {
        return { file: match[1], line: Number(match[2]) || null, from: 'attribute' };
      }
    }
    const path = tagged.getAttribute('data-inspector-relative-path');
    if (path) {
      const line = Number(tagged.getAttribute('data-inspector-line')) || null;
      return { file: path, line, from: 'attribute' };
    }
    return null;
  }

  // --- Source maps ------------------------------------------------------------------------------
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function decodeVlq(text, start) {
    const values = [];
    let value = 0;
    let shift = 0;
    for (let i = start; i < text.length; i++) {
      const digit = B64.indexOf(text[i]);
      if (digit < 0) break;
      value += (digit & 31) << shift;
      if (digit & 32) {
        shift += 5;
      } else {
        values.push(value & 1 ? -(value >>> 1) : value >>> 1);
        value = 0;
        shift = 0;
      }
    }
    return values;
  }

  // The original position of generated line/column (both 0-based), or null. A relative source is
  // resolved against the map's own address, as the spec says, and given as a path on the site.
  function lookup(map, line, column, base) {
    const lines = String(map.mappings || '').split(';');
    let source = 0;
    let origLine = 0;
    let origCol = 0;
    let best = null;
    for (let l = 0; l < lines.length && l <= line; l++) {
      let genCol = 0;
      for (const segment of lines[l].split(',')) {
        if (!segment) continue;
        const v = decodeVlq(segment, 0);
        genCol += v[0];
        if (v.length >= 4) {
          source += v[1];
          origLine += v[2];
          origCol += v[3];
          if (l === line && genCol <= column) best = { source, line: origLine, column: origCol };
        }
      }
    }
    if (!best) return null;
    let file = map.sources?.[best.source];
    if (file == null) return null;
    if (map.sourceRoot && !/^[a-z]+:|^\//i.test(file)) {
      file = map.sourceRoot.replace(/\/?$/, '/') + file;
    }
    if (!/^[a-z]+:|^\//i.test(file)) {
      try {
        const url = new URL(file, base);
        // More "../" than the map's own address has folders: the map was written relative to a
        // folder on disk, not on the site, so the path is a file path (the server makes it
        // relative to the project).
        const ups = /^(?:\.\.\/)*/.exec(file)[0].length / 3;
        const depth = new URL(base).pathname.split('/').length - 2;
        if (ups > depth) file = `/${file.slice(ups * 3)}`;
        else if (url.origin === location.origin) file = url.pathname.replace(/^\//, '');
      } catch {
        // Keep it as the map wrote it.
      }
    }
    return { file, line: best.line + 1, column: best.column + 1 };
  }

  async function fetchText(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500), credentials: 'same-origin' });
    return res.ok ? res.text() : null;
  }

  // One fetch per module: several owners and frames often point into the same one.
  const maps = new Map();
  async function mapped(url, line, column) {
    if (!maps.has(url)) maps.set(url, loadMap(url));
    const loaded = await maps.get(url);
    if (!loaded) return null;
    const { map, base } = loaded;
    // Index maps (several maps in one, as Turbopack writes) are flattened by offset.
    if (Array.isArray(map.sections)) {
      let pick = null;
      for (const section of map.sections) {
        const o = section.offset;
        if (o.line < line || (o.line === line && o.column <= column)) pick = section;
      }
      if (!pick?.map) return null;
      const dl = line - pick.offset.line;
      const dc = dl === 0 ? column - pick.offset.column : column;
      return lookup(pick.map, dl, dc, base);
    }
    return lookup(map, line, column, base);
  }

  async function loadMap(url) {
    let script;
    try {
      script = new URL(url);
    } catch {
      return null;
    }
    // Only the page's own server: a dev build serves its modules and maps from there.
    if (script.origin !== location.origin) return null;
    const code = await fetchText(script.href);
    if (!code) return null;
    const at = code.lastIndexOf('sourceMappingURL=');
    const ref =
      at > 3 && /\/\/[#@] $/.test(code.slice(at - 4, at))
        ? /^\S+/.exec(code.slice(at + 17))?.[0]
        : null;
    if (!ref) return null;
    let map;
    let base = script;
    if (ref.startsWith('data:')) {
      const comma = ref.indexOf(',');
      const body = ref.slice(comma + 1);
      const text = /;base64$/.test(ref.slice(0, comma))
        ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)))
        : decodeURIComponent(body);
      map = JSON.parse(text);
    } else {
      const mapUrl = new URL(ref, script);
      if (mapUrl.origin !== location.origin) return null;
      base = mapUrl;
      const text = await fetchText(mapUrl.href);
      if (!text) return null;
      map = JSON.parse(text);
    }
    return { map, base };
  }

  // --- React ------------------------------------------------------------------------------------
  const fiberKey = Object.keys(el).find(
    (key) => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'),
  );
  const nameOf = (type) =>
    typeof type === 'function' || typeof type === 'object'
      ? type?.displayName || type?.name || type?.render?.displayName || type?.render?.name || null
      : null;

  // Components a framework puts around the site's own, by name: Next's app router (its client
  // tree and the server tree it renders, in Next 15 and 16), React Router and Remix. They say nothing about which
  // part of the site an element is, so the Components line leaves them out.
  const INTERNAL = new Set(
    (
      'Fragment Suspense StrictMode ' +
      // Next.js
      'AppRouter Router ServerRoot Root HotReload ReactDevOverlay AppDevOverlay DevOverlay ' +
      'AppDevOverlayErrorBoundary RootErrorBoundary DevRootHTTPAccessFallbackBoundary ' +
      'RedirectErrorBoundary RedirectBoundary InnerLayoutRouter OuterLayoutRouter LayoutRouter ' +
      'SegmentViewNode SegmentViewStateNode SegmentStateProvider SegmentBoundaryTriggerNode ' +
      'ScrollAndFocusHandler InnerScrollAndFocusHandler InnerScrollAndMaybeFocusHandler ' +
      'ScrollHandler InnerScrollHandler LoadingBoundaryProvider OfflineProvider HandleRedirect ' +
      'RuntimeStylesForWebpack NotAllowedRootHTTPFallbackError ReplaySsrOnlyErrors ' +
      'RootLevelDevOverlayElement DefaultGlobalError ' +
      'RenderFromTemplateContext LoadingBoundary ErrorBoundary ErrorBoundaryHandler ' +
      'HTTPAccessFallbackBoundary HTTPAccessFallbackErrorBoundary NotFoundBoundary NotFoundErrorBoundary ' +
      'ClientPageRoot ClientSegmentRoot MetadataBoundary ViewportBoundary OutletBoundary ' +
      'RootLayoutBoundary MetadataOutlet MetadataWrapper AsyncMetadata AsyncMetadataOutlet ' +
      'NonIndex StreamingMetadataOutlet RuntimeStyles PathnameContextProviderAdapter ' +
      'AppRouterAnnouncer HistoryUpdater Head HeadManager ' +
      // React Router and Remix
      'RenderedRoute RenderErrorBoundary DataRoutes Routes Route Outlet RouterProvider ' +
      'BrowserRouter HashRouter MemoryRouter StaticRouter StaticRouterProvider HydratedRouter ' +
      'ServerRouter RemixBrowser RemixServer RemixRoute RemixRouteError RemixErrorBoundary ' +
      'RemixRootDefaultErrorBoundary RemixRootDefaultHydrateFallback DefaultHydrateFallback ' +
      'WithComponentProps WithErrorBoundaryProps WithHydrateFallbackProps ScrollRestoration'
    ).split(' '),
  );
  const CONTEXT = /^Symbol\(react\.(context|provider|consumer)\)$/;
  const isContext = (type) =>
    typeof type === 'object' && type !== null && CONTEXT.test(String(type.$$typeof));
  // Bundlers rename clashing functions with a number (React Router 7 ships `DataRoutes2`).
  const keep = (name, names) =>
    name &&
    !names.includes(name) &&
    !INTERNAL.has(name.replace(/\d+$/, '')) &&
    !/^__next_/.test(name);

  function reactComponents(fiber) {
    const names = [];
    for (let f = fiber, hops = 0; f && names.length < 4 && hops < 400; f = f.return, hops++) {
      const name = typeof f.type === 'string' || isContext(f.type) ? null : nameOf(f.type);
      if (keep(name, names)) names.unshift(name);
      // Server components never become fibers: React 19 dev builds list the ones that made this
      // part of the tree on the fiber's _debugInfo, outermost first.
      const info = Array.isArray(f._debugInfo) ? f._debugInfo : [];
      for (let i = info.length - 1; i >= 0 && names.length < 4; i--) {
        const server = typeof info[i]?.name === 'string' ? info[i].name : null;
        if (keep(server, names)) names.unshift(server);
      }
    }
    return names;
  }

  // "at Button (http://localhost:5173/src/Hero.jsx:3:26)" → each frame that isn't plainly a
  // library's, top first. In a bundle every frame has the bundle's address, so the source map
  // decides which are the site's own. Webpack's addresses have brackets in them
  // ("webpack-internal:///(app-pages-browser)/./app/Counter.js"), and a server component's frame
  // comes back prefixed "about://React/<env>/".
  function frames(stack) {
    const list = [];
    for (const raw of String(stack || '').split('\n')) {
      if (/react[-_]stack[-_]bottom[-_]frame/.test(raw)) break;
      // React 19.0 wrote "rsc://React/<env>/", later releases "about://React/<env>/".
      const server = /(?:about|rsc):\/\/React\//.test(raw);
      const line = raw.replace(/(?:about|rsc):\/\/React\/[^/]+\//, '');
      const match = /\(?((?:https?|webpack-internal|file):\/\/\S+?):(\d+):(\d+)\)?\s*$/.exec(line);
      if (!match) continue;
      const url = match[1];
      // A Next build chunk is only a library's if the dev server says so: the server component
      // that made most of an App Router page lives in one.
      const next = NEXT_FRAME.test(url) && !/\/node_modules\//.test(url);
      if (!next && LIBRARY.test(url)) continue;
      const method = /^\s*at (?:async )?([^\s(]+) \(/.exec(raw)?.[1] || '<unknown>';
      list.push({ url, line: Number(match[2]), column: Number(match[3]), server, next, method });
    }
    return list;
  }

  // Next's dev server maps its own frames, the way its error overlay does: one POST with the frames
  // of one stack, answered with each frame's original file (relative to the project) and line.
  // Anything else (not Next, an older Next, a slow server) is no answer, and the module's name
  // still goes without a line, as before. The first failure stops further asks, and the timeout
  // stays well inside the panel's 3 seconds for the whole lookup, so a slow server costs the line,
  // not the file.
  const NEXT_FRAME = /\/\.next\/|^webpack-internal:/;
  const nextAnswers = new Map();
  let nextDown = false;
  // A Next app with a basePath serves its dev endpoints under it, as it does its scripts.
  function nextBase() {
    for (const script of document.querySelectorAll('script[src*="/_next/"]')) {
      try {
        const url = new URL(script.src, location.href);
        if (url.origin === location.origin) return url.pathname.split('/_next/')[0];
      } catch {
        // Not an address.
      }
    }
    return '';
  }
  function askNext(asked, server) {
    if (nextDown) return Promise.resolve([]);
    const key = JSON.stringify([server, asked.map((f) => [f.url, f.line, f.column])]);
    if (!nextAnswers.has(key)) {
      const body = JSON.stringify({
        frames: asked.map((f) => ({
          file: f.url,
          methodName: f.method,
          arguments: [],
          line1: f.line,
          column1: f.column,
        })),
        isServer: server,
        isEdgeServer: false,
        isAppDirectory: true,
      });
      const answer = fetch(`${nextBase()}/__nextjs_original-stack-frames`, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(1200),
        credentials: 'same-origin',
      })
        .then(async (res) => {
          if (!res.ok || !/json/.test(res.headers.get('content-type') || '')) throw new Error();
          const list = await res.json();
          if (!Array.isArray(list)) throw new Error();
          return list.map(originalOf);
        })
        .catch(() => {
          nextDown = true;
          return [];
        });
      nextAnswers.set(key, answer);
    }
    return nextAnswers.get(key);
  }
  function originalOf(answer) {
    const frame = answer?.status === 'fulfilled' ? answer.value?.originalStackFrame : null;
    if (!frame?.file || frame.ignored || LIBRARY.test(frame.file)) return null;
    return { file: String(frame.file), line: frame.line1 ?? null, column: frame.column1 ?? null };
  }
  // Each Next frame of one stack → its original, or null. Server and browser frames are asked
  // separately: the endpoint takes one isServer for all the frames it's sent.
  async function fromNext(list) {
    const found = new Map();
    await Promise.all(
      [true, false].map(async (server) => {
        const asked = list.filter((frame) => frame.next && frame.server === server);
        if (!asked.length) return;
        const answers = await askNext(asked, server);
        for (const [i, frame] of asked.entries()) found.set(frame, answers[i] || null);
      }),
    );
    return found;
  }

  const sitePath = (address) => {
    try {
      const url = new URL(address);
      return url.origin === location.origin ? url.pathname.replace(/^\//, '') : address;
    } catch {
      return address;
    }
  };

  async function fromReact() {
    if (!fiberKey) return null;
    const fiber = el[fiberKey];
    const components = reactComponents(fiber);
    // The element's own JSX first; if that's inside a library component, the nearest owner whose
    // JSX is in the site's code.
    let unmapped = null;
    for (let f = fiber, hops = 0; f && hops < 12; f = f._debugOwner, hops++) {
      const source = f._debugSource;
      if (source?.fileName && !LIBRARY.test(source.fileName)) {
        return {
          file: source.fileName,
          line: source.lineNumber ?? null,
          column: source.columnNumber ?? null,
          from: 'react',
          components,
        };
      }
      const list = frames(f._debugStack?.stack);
      const fromServer = await fromNext(list);
      for (const frame of list) {
        let original = fromServer.get(frame) || null;
        if (original) return { ...original, from: 'react', components };
        // A build chunk the dev server didn't map can't be mapped here either.
        if (frame.next && /\/\.next\//.test(frame.url)) continue;
        try {
          if (!frame.next) original = await mapped(frame.url, frame.line - 1, frame.column - 1);
        } catch {
          // No map, or not one we can read.
        }
        if (original && !LIBRARY.test(original.file)) {
          return { ...original, from: 'react', components };
        }
        // Without a map, the module is still worth saying, but without a line: the line in the
        // served code isn't the line in the file.
        if (!original && !unmapped) unmapped = sitePath(frame.url);
      }
    }
    if (unmapped) return { file: unmapped, line: null, from: 'react', components };
    return components.length ? { file: null, line: null, from: 'react', components } : null;
  }

  // --- Vue --------------------------------------------------------------------------------------
  function fromVue() {
    let instance = null;
    for (let node = el; node && !instance; node = node.parentElement) {
      instance = node.__vueParentComponent || null;
    }
    if (!instance) {
      // Vue 2 keeps the instance on its root element.
      const vm = [el, ...ancestors(el)].find((node) => node.__vue__)?.__vue__;
      if (vm?.$options?.__file) {
        return { file: vm.$options.__file, line: null, from: 'vue', components: [] };
      }
      return null;
    }
    const components = [];
    for (let c = instance; c && components.length < 4; c = c.parent) {
      const name = c.type?.__name || c.type?.name;
      if (name && !components.includes(name)) components.unshift(name);
    }
    let file = null;
    for (let c = instance; c && !file; c = c.parent) {
      if (c.type?.__file && !LIBRARY.test(c.type.__file)) file = c.type.__file;
    }
    return file || components.length ? { file, line: null, from: 'vue', components } : null;
  }

  function ancestors(node) {
    const list = [];
    for (let n = node.parentElement; n && list.length < 30; n = n.parentElement) list.push(n);
    return list;
  }

  const found = fromAttributes() || (await fromReact()) || fromVue();
  if (!found) return null;
  return {
    file: found.file ? shorten(found.file).slice(0, 400) : null,
    line: Number.isInteger(found.line) && found.line > 0 ? found.line : null,
    column: Number.isInteger(found.column) && found.column > 0 ? found.column : null,
    from: found.from,
    components: (found.components || []).map((name) => String(name).slice(0, 60)).slice(0, 4),
  };
}
