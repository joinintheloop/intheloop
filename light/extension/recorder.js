// What the page already knows: its console errors and its failed requests since it last loaded.
// Runs in the page's own world (console, fetch and XMLHttpRequest are the page's there). Once the
// person has pressed Point on a site, the panel registers this for that site at document_start,
// so it sees everything from the first line; the first time, the panel injects it when Point is
// pressed, and failed requests from before then still come from the browser's resource timing.
// It keeps a short list in the page's memory and sends nothing anywhere: the panel reads it
// (readRecord in panel.js) only when the person sends feedback.
(() => {
  const KEY = Symbol.for('intheloop.record');
  if (window[KEY]) return;
  const MAX = 30;
  // fromStart: registered for this site, so it ran before the page's own scripts. Injected
  // later, it has seen only what happened since.
  const record = { fromStart: document.readyState === 'loading', errors: [], requests: [] };
  Object.defineProperty(window, KEY, { value: record });

  const clip = (value, max) => {
    const text = String(value ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    return text.length > max ? `${text.slice(0, max)}…` : text;
  };
  // The extension's own lookups (source.js asks a Next dev server and reads source maps from the
  // page's world) aren't the page's failures.
  const OURS = /\/__nextjs_original-stack-frames|\.map(\?|$)/;
  const push = (list, entry) => {
    if (entry.url && OURS.test(entry.url)) return;
    // The same error a hundred times in a loop is one line with a count.
    const last = list.at(-1);
    const same =
      last && Object.keys(entry).every((key) => key === 'at' || last[key] === entry[key]);
    if (same) last.count = (last.count ?? 1) + 1;
    else if (list.length < MAX) list.push({ ...entry, at: Date.now() });
  };
  const text = (value) => {
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  };
  const where = (file, line) => {
    if (!file) return '';
    return clip(line ? `${file}:${line}` : file, 300);
  };

  const original = console.error;
  console.error = function (...args) {
    push(record.errors, { kind: 'console', message: clip(args.map(text).join(' '), 500) });
    return original.apply(this, args);
  };

  window.addEventListener(
    'error',
    (event) => {
      const target = event.target;
      // A script, image or stylesheet that didn't load fires here too, without a message.
      if (target && target !== window && target instanceof Element) {
        // An SVG <image>'s href is an object, not a string.
        const href = target.href?.baseVal ?? target.href;
        const url = target.currentSrc || target.src || href;
        // No status here; readRecord fills it in from resource timing when the server answered.
        if (url) push(record.requests, { method: 'GET', url: clip(url, 400), status: 0 });
        return;
      }
      push(record.errors, {
        kind: 'uncaught',
        message: clip(event.message || text(event.error), 500),
        where: where(event.filename, event.lineno),
      });
    },
    true,
  );
  window.addEventListener('unhandledrejection', (event) => {
    push(record.errors, { kind: 'rejection', message: clip(text(event.reason), 500) });
  });

  const failed = (method, url, status, error) =>
    push(record.requests, {
      method: clip(method || 'GET', 10).toUpperCase(),
      url: clip(url, 400),
      status,
      ...(error ? { error: clip(error, 200) } : {}),
    });

  const fetchOriginal = window.fetch;
  if (fetchOriginal) {
    window.fetch = function (...args) {
      const [input, init] = args;
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method || (input instanceof Request ? input.method : 'GET');
      return fetchOriginal.apply(this, args).then(
        (res) => {
          if (res.status >= 400) failed(method, res.url || url, res.status);
          return res;
        },
        (error) => {
          // A request the page cancelled itself isn't a failure.
          if (error?.name !== 'AbortError') failed(method, url, 0, text(error));
          throw error;
        },
      );
    };
  }

  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (...args) {
    this.__loop = { method: args[0], url: String(args[1]) };
    return open.apply(this, args);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    const info = this.__loop;
    if (info) {
      // This call's listeners only: a page may reuse the object for the next request.
      const done = new AbortController();
      const once = { signal: done.signal };
      this.addEventListener(
        'load',
        () => {
          if (this.status >= 400) failed(info.method, this.responseURL || info.url, this.status);
        },
        once,
      );
      this.addEventListener('error', () => failed(info.method, info.url, 0, 'no response'), once);
      this.addEventListener('timeout', () => failed(info.method, info.url, 0, 'timed out'), once);
      this.addEventListener('loadend', () => done.abort(), once);
    }
    return send.apply(this, args);
  };
})();
