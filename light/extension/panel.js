// In the Loop for Chrome's side panel. It finds the Claude Code sessions started with `loop` (each listens on a
// port on this Mac), sends them what the person pinned, and shows what Claude says back.
// The panel keeps no history of its own: the session replays its thread when the panel connects.

import { findSource } from './source.js';

const params = new URLSearchParams(location.search);
// `?port=` moves the range the panel scans, so a test's session can't be mistaken for a real one.
const PORT_FIRST = Number(params.get('port')) || 47100;
const PORT_COUNT = 20;
const MAX_PINS = 12;
const $ = (id) => document.getElementById(id);
// The session only answers requests that carry this header; a web page can't send it cross-site.
const HEADERS = { 'x-loop': 'extension', 'content-type': 'application/json' };
const fixedTab = Number(params.get('tab')) || null;

const state = {
  sessions: [],
  port: null,
  stream: null,
  connectedAt: 0,
  events: [],
  pins: [],
  pinCount: 0,
  pid: null,
  // Whether Claude is working, as the session last said ({ busy, by, queued, known }).
  work: null,
  pointing: false,
  tab: null,
  sending: false,
  lastSentTab: null,
  // The tab each piece of feedback was sent from, by its number: its "after" is taken there.
  sentTabs: new Map(),
  // Replies that asked for a reload the panel skipped, by event id, with why ('off' or 'pins'):
  // those replies say to reload by hand.
  skippedReloads: new Map(),
  // What the page has logged since it loaded ({ errors, requests }), read when a pin is placed,
  // so the composer can say what goes with the feedback.
  known: null,
  // The Later queue as the session last said (GET /later), and whether its list is open.
  later: null,
  laterOpen: false,
};
// Below this width the page already is the phone view, and no second picture is taken.
const PHONE_MIN_WIDTH = 600;
// The phone picture loads the page a second time, running its scripts again with the same
// cookies, so it is taken only of a dev server on this computer, never a live or signed-in site.
const localHost = (url) => {
  try {
    const { hostname, protocol } = new URL(url);
    if (!/^https?:$/.test(protocol)) return false;
    return /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$|\.(localhost|local|test)$/.test(
      hostname,
    );
  } catch {
    return false;
  }
};
const phoneWanted = (tab) => tab?.width > PHONE_MIN_WIDTH && localHost(tab.url);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base = (port = state.port) => `http://127.0.0.1:${port}`;
const current = () => state.sessions.find((session) => session.port === state.port) ?? null;

// --- The tab being reviewed -------------------------------------------------------------------
async function activeTab() {
  try {
    if (fixedTab) return await chrome.tabs.get(fixedTab);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab ?? null;
  } catch {
    return null;
  }
}

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

async function refreshTab() {
  const tab = await activeTab();
  const changed = tab?.id !== state.tab?.id || tab?.url !== state.tab?.url;
  state.tab = tab;
  let host = '';
  try {
    host = tab?.url ? new URL(tab.url).host : '';
  } catch {
    // Not a page with a host.
  }
  $('page').textContent = host;
  if (changed) {
    state.known = null;
    await followRoute();
  }
}

// A page's origin remembers which project it was last sent to, so with several terminals open the
// right session is already selected when you switch tabs.
async function followRoute() {
  // A draft belongs to the session it was pinned for; don't move it to another project.
  if (state.pins.length > 0 || $('note').value.trim()) return;
  const origin = originOf(state.tab?.url);
  if (!origin) return;
  const { routes = {} } = await chrome.storage.local.get('routes');
  const session = state.sessions.find((candidate) => candidate.cwd === routes[origin]);
  if (session && session.port !== state.port) connect(session.port);
}

async function rememberRoute() {
  const origin = originOf(state.tab?.url);
  const session = current();
  if (!origin || !session) return;
  const { routes = {} } = await chrome.storage.local.get('routes');
  routes[origin] = session.cwd;
  await chrome.storage.local.set({ routes });
}

// --- Sessions ---------------------------------------------------------------------------------
async function hello(port) {
  try {
    const res = await fetch(`${base(port)}/hello`, {
      headers: HEADERS,
      signal: AbortSignal.timeout(700),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body.app === 'loop' ? body : null;
  } catch {
    return null;
  }
}

async function scan() {
  const ports = Array.from({ length: PORT_COUNT }, (_, index) => PORT_FIRST + index);
  state.sessions = (await Promise.all(ports.map(hello))).filter(Boolean);
  const here = current();
  if (here && state.pid !== null && here.pid !== state.pid) {
    // The same port, a new session: its thread starts again from the top.
    connect(here.port);
  } else if (!here) {
    disconnect();
    if (state.sessions.length > 0) {
      await followRoute();
      if (!current()) connect(state.sessions[0].port);
    }
  }
  render();
}

function disconnect() {
  state.stream?.abort();
  state.stream = null;
  state.port = null;
  state.events = [];
  state.work = null;
  state.later = null;
  $('review').hidden = true;
  $('later-bar').hidden = true;
  $('later').hidden = true;
}

function onEvent(event) {
  // Whether Claude is working: only the latest counts, and it isn't part of the thread.
  if (event.type === 'state') {
    state.work = event;
    render();
    return;
  }
  // The Later queue changed: read it again. Not part of the thread either.
  if (event.type === 'later') {
    checkLater();
    return;
  }
  if (state.events.some((seen) => seen.id === event.id)) return;
  state.events.push(event);
  const live = event.at > state.connectedAt;
  // A Later item that started on its own: its "after" is taken only if this tab is its page.
  if (event.type === 'feedback' && event.later && live) {
    state.sentTabs.set(event.n, samePage(state.tab?.url, event.url) ? state.tab.id : -1);
  }
  if (event.type === 'reply' && event.reload && live) {
    const skipped = reloadPage();
    if (skipped) state.skippedReloads.set(event.id, skipped);
  }
  // Once Claude's change is on the page, take the "after" picture for that feedback.
  if (live && event.n && (event.type === 'change' || (event.type === 'reply' && event.reload))) {
    afterShot(event.n);
  }
  render();
}

// --- Before and after -------------------------------------------------------------------------
// The "before" is taken when the feedback is sent (send). The "after" is taken here, once the page
// has reloaded (or a dev server has swapped the change in), on the tab the feedback came from.
const afterTimers = new Map();
function afterShot(n) {
  clearTimeout(afterTimers.get(n));
  afterTimers.set(
    n,
    setTimeout(async () => {
      afterTimers.delete(n);
      const id = state.sentTabs.get(n) ?? state.lastSentTab;
      if (id == null || id !== state.tab?.id || state.pointing) return;
      for (let i = 0; i < 40; i++) {
        const tab = await chrome.tabs.get(id).catch(() => null);
        if (!tab) return;
        if (tab.status === 'complete') break;
        await wait(250);
      }
      await wait(600);
      if (id !== state.tab?.id || state.pointing) return;
      const shot = await capture();
      if (!shot || !current()) return;
      try {
        await fetch(`${base()}/after`, {
          method: 'POST',
          headers: HEADERS,
          body: JSON.stringify({ n, shot }),
        });
      } catch {
        // The session ended; the reply still stands.
      }
    }, 900),
  );
}

// Pictures the session keeps, as object URLs, fetched once each. `version` is the event that
// last wrote the file: a second "after" replaces the first under the same name.
const pictures = new Map();
function picture(name, version) {
  const key = `${state.port}:${state.pid}:${name}:${version}`;
  if (!pictures.has(key)) {
    pictures.set(
      key,
      fetch(`${base()}/shots/${name}?v=${version}`, { headers: HEADERS })
        .then((res) => (res.ok ? res.blob() : null))
        .then((blob) => (blob ? URL.createObjectURL(blob) : null))
        .catch(() => null),
    );
  }
  return pictures.get(key);
}

async function undo(n, button) {
  button.disabled = true;
  showError('');
  try {
    const res = await fetch(`${base()}/undo`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({ n }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      state.lastSentTab ??= state.tab?.id ?? null;
      reloadPage();
      return;
    }
    button.disabled = false;
    if (body.error === 'changed-since') {
      showError(
        `${names(body.files)} changed again since, so Undo would lose that. Undo the newer change first, or ask Claude.`,
      );
    } else if (body.error === 'write-failed' && body.files?.length) {
      showError(`${names(body.files)} couldn't be put back. Check them, or ask Claude.`);
    } else if (body.error === 'read-failed') {
      showError("Undo couldn't read the old files from git, so nothing was changed.");
    } else {
      showError("That couldn't be undone. Is the terminal still open?");
    }
  } catch {
    button.disabled = false;
    showError("That didn't reach the session. Is the terminal still open?");
  }
}

// "style.css and badge.html", "a.css, b.html, c.js and 4 more": file names, not paths.
function names(files = [], count = files.length) {
  const short = files.map((file) => file.split('/').pop());
  const shown = short.slice(0, 3);
  const more = count - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  if (shown.length < 2) return shown.join('');
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

// The session's event stream (server-sent events, read by hand because EventSource can't send the
// header the session asks for). It replays the thread on connect and resumes after a drop.
// The project's morning review (server/review.mjs), named under the top bar while any of its
// proposals waits for Keep, Adjust or Undo. The page itself opens in a tab.
async function checkReview(port = state.port) {
  let open = 0;
  try {
    const res = await fetch(`${base(port)}/review`, { headers: HEADERS });
    const { review } = res.ok ? await res.json() : {};
    open = (review?.items ?? []).filter((item) => item.proposal && !item.mark).length;
  } catch {
    // No review, or an older session without one.
  }
  if (port !== state.port) return;
  $('review').hidden = open === 0;
  $('review-text').textContent =
    `Morning review: ${open} proposal${open === 1 ? '' : 's'} to look at`;
}

async function connect(port) {
  disconnect();
  const stream = new AbortController();
  state.stream = stream;
  state.port = port;
  state.connectedAt = Date.now();
  state.pid = current()?.pid ?? null;
  // A reply from this session reloads a tab only once something has been sent to it from one.
  state.lastSentTab = null;
  state.sentTabs.clear();
  state.skippedReloads.clear();
  render();
  checkReview(port);
  checkLater(port);
  let lastId = 0;
  while (state.stream === stream) {
    try {
      const res = await fetch(`${base(port)}/events`, {
        headers: { ...HEADERS, 'last-event-id': String(lastId) },
        signal: stream.signal,
      });
      if (!res.ok) throw new Error(String(res.status));
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let end = buffer.indexOf('\n\n');
        while (end >= 0) {
          const data = buffer
            .slice(0, end)
            .split('\n')
            .find((line) => line.startsWith('data: '));
          buffer = buffer.slice(end + 2);
          if (data) {
            const event = JSON.parse(data.slice(6));
            lastId = Math.max(lastId, event.id);
            onEvent(event);
          }
          end = buffer.indexOf('\n\n');
        }
      }
    } catch {
      // Dropped, or the session ended; the next scan decides which.
    }
    if (state.stream !== stream) return;
    await wait(1000);
    const again = await hello(port);
    if (again?.pid !== state.pid) {
      if (state.stream === stream) scan();
      return;
    }
  }
}

// Reloads the tab the feedback came from. When it skips the reload it says why ('off' or 'pins'),
// so the reply can say to reload by hand; null when it reloaded.
function reloadPage() {
  if (!$('reload').checked) return 'off';
  // A reload would wipe pins that haven't been sent yet.
  if (state.pins.length > 0 || state.pointing) return 'pins';
  const id = state.lastSentTab ?? state.tab?.id;
  if (id == null) return 'off';
  chrome.tabs.reload(id).catch(() => {
    // The tab was closed.
  });
  return null;
}

// --- Pointing ---------------------------------------------------------------------------------
async function toTab(message) {
  if (state.tab?.id == null) return;
  try {
    await chrome.tabs.sendMessage(state.tab.id, message);
  } catch {
    // No picker in this tab yet.
  }
}

async function setPointing(on) {
  showError('');
  if (on) {
    await refreshTab();
    try {
      await chrome.scripting.executeScript({
        target: { tabId: state.tab.id, allFrames: true },
        files: ['picker.js'],
      });
      await recordOn(state.tab);
    } catch {
      showError("In the Loop can't point on this page. Try it on your site or an artifact.");
      on = false;
    }
  }
  state.pointing = on;
  await toTab({ type: 'loop:mode', on });
  render();
}

// The visible part of the tab as a JPEG data URL. `crop` is a box in the page's CSS pixels, out
// of a viewport `viewport` CSS pixels wide (the phone-width picture is cut from the middle).
async function capture(crop = null, viewport = 0) {
  if (!state.tab) return null;
  try {
    const raw = await chrome.tabs.captureVisibleTab(state.tab.windowId, {
      format: 'jpeg',
      quality: 85,
    });
    const image = await createImageBitmap(await (await fetch(raw)).blob());
    const ratio = crop && viewport ? image.width / viewport : 1;
    const from = crop
      ? {
          x: Math.round(crop.x * ratio),
          y: Math.round(crop.y * ratio),
          width: Math.round(crop.width * ratio),
          height: Math.round(crop.height * ratio),
        }
      : { x: 0, y: 0, width: image.width, height: image.height };
    const scale = Math.min(1, 1400 / from.width);
    const canvas = new OffscreenCanvas(
      Math.round(from.width * scale),
      Math.round(from.height * scale),
    );
    canvas
      .getContext('2d')
      .drawImage(image, from.x, from.y, from.width, from.height, 0, 0, canvas.width, canvas.height);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

// Which file the element comes from, when the page is a dev build that says (source.js). It runs
// in the page's own world, in the frame the pin was placed in, and returns plain data or null.
async function sourceOf(frameId, id) {
  if (state.tab?.id == null) return null;
  try {
    const lookup = chrome.scripting
      .executeScript({
        target: { tabId: state.tab.id, frameIds: [frameId ?? 0] },
        world: 'MAIN',
        func: findSource,
        args: [id],
      })
      .then(([result]) => result?.result ?? null);
    // A slow dev server mustn't hold up the pin, or a ⌘↵ send: past 3 s it goes without.
    return await Promise.race([lookup, wait(3000).then(() => null)]);
  } catch {
    return null;
  }
}

// --- What the page already knows ------------------------------------------------------------
// Console errors and failed requests since the page loaded (recorder.js keeps them in the page).
// Once Point has been pressed on a site, the recorder is registered for it, so after the next
// reload it sees everything from the start. Failed requests from before it ran still show in the
// browser's resource timing, which this reads too. Runs in the page's world, self-contained.
function readRecord() {
  const record = window[Symbol.for('intheloop.record')];
  const OURS = /\/__nextjs_original-stack-frames|\.map(\?|$)/;
  const requests = (record?.requests ?? []).map((r) => ({ ...r }));
  for (const entry of performance.getEntriesByType('resource')) {
    const status = entry.responseStatus;
    if (!(status >= 400) || OURS.test(entry.name)) continue;
    const url = entry.name.slice(0, 400);
    const known = requests.filter((r) => r.url === url);
    if (known.some((r) => r.status === status)) continue;
    // A broken image or script the recorder saw without a status: the server did answer.
    const unanswered = known.find((r) => r.status === 0 && !r.error);
    if (unanswered) unanswered.status = status;
    // From before the recorder started: the method isn't known.
    else if (requests.length < 30) requests.push({ method: '', url, status });
  }
  return {
    url: location.href,
    fromStart: Boolean(record?.fromStart),
    errors: (record?.errors ?? []).slice(0, 30),
    requests: requests.slice(0, 30),
  };
}

async function pageRecord() {
  if (state.tab?.id == null) return null;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: state.tab.id, allFrames: true },
      world: 'MAIN',
      func: readRecord,
    });
    const top = results.find((r) => r.frameId === 0)?.result;
    if (!top) return null;
    const page = { fromStart: top.fromStart, errors: [], requests: [] };
    // Frames' entries (an artifact's) say which frame they came from.
    for (const { frameId, result } of results) {
      if (!result) continue;
      const frame = frameId === 0 ? undefined : result.url;
      page.errors.push(...result.errors.map((e) => ({ ...e, frame })));
      page.requests.push(...result.requests.map((r) => ({ ...r, frame })));
    }
    page.errors = page.errors.slice(0, 30);
    page.requests = page.requests.slice(0, 30);
    return page;
  } catch {
    return null;
  }
}

// Register the recorder for this site, so from its next load on it sees everything, and start it
// on the page as it is now. Only sites the person has pointed at; nothing runs elsewhere.
async function recordOn(tab) {
  let url;
  try {
    url = new URL(tab.url);
  } catch {
    return;
  }
  if (!/^https?:$/.test(url.protocol)) return;
  // Every port of the host: a dev server's port changes from run to run.
  const match = `${url.protocol}//${url.hostname}/*`;
  try {
    const { recorded = [] } = await chrome.storage.local.get('recorded');
    const list = [match, ...recorded.filter((m) => m !== match)].slice(0, 40);
    await chrome.storage.local.set({ recorded: list });
    await chrome.scripting.unregisterContentScripts({ ids: ['loop-recorder'] }).catch(() => {});
    await chrome.scripting.registerContentScripts([
      {
        id: 'loop-recorder',
        js: ['recorder.js'],
        matches: list,
        runAt: 'document_start',
        world: 'MAIN',
        allFrames: true,
        persistAcrossSessions: true,
      },
    ]);
  } catch {
    // Not registered; the injection below still covers this page from now on.
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      world: 'MAIN',
      files: ['recorder.js'],
    });
  } catch {
    // A page the extension can't run on.
  }
}

async function refreshKnown() {
  state.known = await pageRecord();
  render();
}

// The page 390 wide, with the pins drawn where they land there (picker.js frames it for a
// moment). Pins inside a frame of the page aren't drawn: their selectors belong to that frame.
async function phoneShot(pins) {
  const tab = state.tab;
  if (tab?.id == null || !phoneWanted(tab)) return null;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      files: ['picker.js'],
    });
    const shown = await chrome.tabs.sendMessage(
      tab.id,
      {
        type: 'loop:phone',
        // Element pins only: a region or selected words are drawn on the desktop picture alone.
        pins: pins
          .filter((pin) => !pin.kind && pin.url === tab.url)
          .map((pin) => ({ selector: pin.selector, n: pin.n })),
      },
      { frameId: 0 },
    );
    if (!shown?.rect) return null;
    await wait(80);
    const shot = await capture(shown.rect, shown.viewport);
    await chrome.tabs.sendMessage(tab.id, { type: 'loop:phone-done' }, { frameId: 0 });
    return shot ? { shot, pinned: shown.pinned } : null;
  } catch {
    chrome.tabs.sendMessage(tab.id, { type: 'loop:phone-done' }, { frameId: 0 }).catch(() => {});
    return null;
  }
}

async function onPicked(item, sendNow, frameId) {
  // The picker has drawn the numbered pin by the time this runs; give it a frame, hide the hover
  // outline, and take the picture Claude will look at.
  const looking = sourceOf(frameId, item.id);
  await toTab({ type: 'loop:hide-hover' });
  await wait(140);
  const pin = state.pins.find((candidate) => candidate.id === item.id);
  const shot = await capture();
  const source = await looking;
  if (pin) {
    pin.shot = shot;
    pin.source = source;
  }
  await toTab({ type: 'loop:captured' });
  render();
  if (sendNow) await send();
  else await refreshKnown();
}

// --- Saying it aloud ---------------------------------------------------------------------------
// Hold ⌥ in a note (the one on the page, or the composer here) and the panel listens with
// Chrome's own speech recognition: on this computer when Chrome has the language, else Chrome's
// speech service (ADR-140). Words come back as they are heard; the last ones when ⌥ is let go.
// One listener at a time. `to` is 'page' (the note on the page) or 'panel' (the composer).
// `pending` is a hold still starting (the checks before it listens); letting go cancels it.
const listening = { recognition: null, to: null, text: '', typed: '', pending: null };

function heardText(results) {
  return [...results]
    .map((result) => result[0]?.transcript ?? '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// On this computer when Chrome can (Chrome 139 and later, once the language is installed). The
// install is asked for once in the background, and this hold goes to Chrome's service meanwhile.
async function localSpeech(Recognition, lang) {
  if (typeof Recognition.available !== 'function') return false;
  try {
    const status = await Promise.race([
      Recognition.available({ langs: [lang], processLocally: true }),
      wait(800).then(() => 'unavailable'),
    ]);
    if (status === 'available') return true;
    if (status === 'downloadable' && typeof Recognition.install === 'function') {
      Recognition.install({ langs: [lang], processLocally: true }).catch(() => {});
    }
  } catch {
    // Older Chrome: no on-device option.
  }
  return false;
}

// 'granted', 'prompt' or 'denied'.
async function micState() {
  try {
    return (await navigator.permissions.query({ name: 'microphone' })).state;
  } catch {
    return 'granted';
  }
}

const sayTo = (to, message) => {
  if (to === 'page') toTab({ type: 'loop:heard', ...message });
  else if (message.error) showError(message.error);
  else {
    $('note').value =
      listening.typed && message.text
        ? `${listening.typed.trimEnd()} ${message.text}`
        : listening.typed || message.text;
    render();
  }
};

// Starts listening, or says why it can't. Returns { ok } or { error }.
async function startListening(to) {
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  if (!Recognition) return { error: "This Chrome can't turn speech into text. Type the note." };
  // Whatever was listening ends here, and whoever it was writing to hears that it did.
  stopListening(true, to);
  const hold = { cancelled: false };
  listening.pending = hold;
  const mic = await micState();
  if (mic !== 'granted' && listening.pending === hold) listening.pending = null;
  if (mic === 'denied') {
    return {
      error:
        "Chrome blocked the microphone for In the Loop. Allow it in Chrome's settings, under Privacy and security, Site settings, Microphone.",
    };
  }
  // A side panel can't ask for the microphone itself, so the first time a small window asks.
  if (mic !== 'granted') {
    // Its own small window, so the page and the open note stay where they are.
    chrome.windows.create({
      url: chrome.runtime.getURL('mic.html'),
      type: 'popup',
      width: 520,
      height: 420,
    });
    return { error: 'Allow the microphone in the window that just opened, then hold ⌥ again.' };
  }
  const lang = navigator.language || 'en-US';
  const recognition = new Recognition();
  recognition.lang = lang;
  recognition.continuous = true;
  recognition.interimResults = true;
  if (await localSpeech(Recognition, lang)) recognition.processLocally = true;
  // Let go while the checks above ran: never start listening.
  if (hold.cancelled || listening.pending !== hold) {
    if (listening.pending === hold) listening.pending = null;
    setTimeout(() => sayTo(to, { text: '', done: true }), 0);
    return { ok: true };
  }
  listening.pending = null;
  listening.recognition = recognition;
  listening.to = to;
  listening.text = '';
  listening.typed = to === 'panel' ? $('note').value : '';
  recognition.onresult = (event) => {
    if (listening.recognition !== recognition) return;
    listening.text = heardText(event.results);
    sayTo(to, { text: listening.text });
  };
  recognition.onerror = (event) => {
    if (listening.recognition !== recognition) return;
    const why = {
      'not-allowed': 'Chrome blocked the microphone. Allow it for In the Loop, then try again.',
      'no-speech': "Didn't hear anything. Hold ⌥ and speak.",
      network: "Chrome's speech service didn't answer. Type the note.",
      'audio-capture': 'No microphone found.',
    }[event.error];
    // A hold ended before any words isn't worth a message.
    if (why && event.error !== 'aborted') sayTo(to, { error: why });
  };
  recognition.onend = () => {
    if (listening.recognition !== recognition) return;
    listening.recognition = null;
    sayTo(to, { text: listening.text, done: true });
  };
  try {
    recognition.start();
  } catch {
    listening.recognition = null;
    return { error: "Couldn't start listening. Try again." };
  }
  return { ok: true };
}

// `drop`: cut it off because another hold is starting, for `next` ('page' or 'panel'). The note
// it was writing to is told it ended, unless the new hold is for that same note.
function stopListening(drop = false, next = null) {
  if (listening.pending) listening.pending.cancelled = true;
  const recognition = listening.recognition;
  if (!recognition) return;
  if (drop) {
    listening.recognition = null;
    recognition.abort();
    // Its own end is ignored now, so tell the note it was writing to.
    if (listening.to !== next) sayTo(listening.to, { text: listening.text, done: true });
  } else recognition.stop();
}

function syncNumbers() {
  const numbers = Object.fromEntries(state.pins.map((pin) => [pin.id, pin.n]));
  toTab({ type: 'loop:numbers', numbers });
}

// --- Sending ----------------------------------------------------------------------------------
// Send now, or (later = true) put it in the session's Later queue (server/later.mjs).
async function send(later = false) {
  const note = $('note').value.trim();
  if (state.sending || !current() || (!note && state.pins.length === 0)) return;
  state.sending = true;
  render();
  showError('');
  try {
    // The page as it is now, without our pins on it: the "before" under Claude's reply.
    await toTab({ type: 'loop:pins-visible', on: false });
    await wait(60);
    const before = await capture();
    await toTab({ type: 'loop:pins-visible', on: true });
    // With pins only, as the composer says; a note on its own goes as it is.
    const pinned = state.pins.length > 0;
    const page = pinned ? await pageRecord() : null;
    const phone = pinned ? await phoneShot(state.pins) : null;
    const payload = {
      note,
      url: state.tab?.url ?? '',
      title: state.tab?.title ?? '',
      viewport: state.tab?.width ? { width: state.tab.width, height: state.tab.height } : null,
      items: state.pins.map(({ id, ...item }) => item),
      shot: state.pins.length === 0 ? before : null,
      before,
      phone: phone?.shot ?? null,
      phonePinned: phone ? phone.pinned : undefined,
      page,
    };
    const res = await fetch(`${base()}${later ? '/later' : '/feedback'}`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (later && res.status === 404) throw new Error('old');
      if (later && body.error) throw new Error(body.error);
      throw new Error(String(res.status));
    }
    const sent = await res.json().catch(() => ({}));
    if (!later) {
      state.lastSentTab = state.tab?.id ?? null;
      if (sent.n) state.sentTabs.set(sent.n, state.lastSentTab);
    }
    state.pins = [];
    state.pinCount = 0;
    state.known = null;
    $('note').value = '';
    await toTab({ type: 'loop:clear' });
    await rememberRoute();
    if (state.pointing) await setPointing(false);
    if (later) checkLater();
  } catch (error) {
    if (error.message === 'old') {
      showError('This session started before Later existed. Start it again with `loop` to use it.');
    } else if (later && !/^\d+$/.test(error.message) && error.message !== 'Failed to fetch') {
      showError(`Not queued: ${error.message}.`);
    } else {
      showError("That didn't reach the session. Is the terminal still open?");
      scan();
    }
  }
  state.sending = false;
  render();
}

// --- Later ------------------------------------------------------------------------------------
// Sent as Later, a note waits in the session's queue and runs on its own when the session has
// sat idle, edits inside the project folder only (server/later.mjs). The bar under the top bar
// says how many wait; it opens the list, where each one can run now or go, and each finished one
// has its before and after and Undo.

const samePage = (a, b) => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname && x.search === y.search;
  } catch {
    return false;
  }
};

async function checkLater(port = state.port) {
  let later = null;
  try {
    const res = await fetch(`${base(port)}/later`, { headers: HEADERS });
    later = res.ok ? await res.json() : null;
  } catch {
    // An older session without Later.
  }
  if (port !== state.port) return;
  state.later = later;
  renderLater();
}

// "after 10 idle minutes" / "in 4 min" / "next on the last day": when the next one starts.
function laterWhen(later) {
  const { rule, settings, idle } = later;
  if (later.running) return 'running now';
  if (!settings.auto) return 'waits for Run now';
  if (!later.git) return 'needs git to run on its own';
  if (rule.why === 'usage') return `paused at ${Math.floor(rule.used)}% of the week`;
  if (idle && rule.startsIn != null)
    return `starts in ${Math.max(1, Math.ceil(rule.startsIn / 60_000))} min`;
  return `after ${settings.idle} idle min`;
}

function laterRule(later) {
  const { settings, plan, rule } = later;
  if (!settings.auto) return 'Later items wait here until you press Run now.';
  const parts = [
    `Runs on its own once the session has sat idle ${settings.idle} minutes, one at a time, editing only files in ${current()?.name ?? 'this folder'}. Anything else (other folders, installs, the network) waits for your click.`,
  ];
  if (plan) {
    parts.push(
      rule.lastDay
        ? `Last day before your weekly reset: it keeps going until ${100 - settings.floor}% of the week is used (now ${Math.floor(plan.used)}%).`
        : `It stops at ${settings.cap}% of your week (now ${Math.floor(plan.used)}%); on the last day before the reset, at ${100 - settings.floor}%.`,
    );
  }
  if (!later.git)
    parts.push(
      'This folder has no git, so nothing runs on its own: In the Loop checkpoints the files in git first.',
    );
  return parts.join(' ');
}

function renderLater() {
  const later = state.later;
  const items = later?.items ?? [];
  const waiting = items.filter((item) => item.state === 'waiting').length;
  const show = Boolean(later) && items.length > 0;
  $('later-bar').hidden = !show;
  if (!show) {
    $('later').hidden = true;
    return;
  }
  const done = items.filter((item) => item.state === 'done').length;
  $('later-text').textContent = waiting
    ? `Later: ${waiting} waiting`
    : later.running
      ? 'Later: 1 running'
      : `Later: ${done || items.length} done`;
  $('later-when').textContent = waiting || later.running ? laterWhen(later) : '';
  $('later-bar').setAttribute('aria-expanded', String(state.laterOpen));
  $('later').hidden = !state.laterOpen;
  if (!state.laterOpen) return;
  $('later-rule').textContent = laterRule(later);
  $('later-auto').checked = later.settings.auto;
  // Newest first: what you just queued is on top.
  $('later-items').replaceChildren(...[...items].reverse().map(laterItem));
}

function laterItem(item) {
  const li = el('li');
  const head = el('div', 'what');
  const label = { waiting: 'Waiting', running: 'Running', done: 'Done', stopped: 'Stopped' }[
    item.state
  ];
  head.append(el('span', `tag ${item.state}`, label));
  const pins = item.pins.filter(Boolean);
  head.append(
    document.createTextNode(
      item.note ||
        pins.join(' · ') ||
        `${item.pins.length} pin${item.pins.length === 1 ? '' : 's'}`,
    ),
  );
  li.append(head);
  if (item.url) li.append(el('div', 'where', item.url.replace(/^https?:\/\//, '')));
  if (item.reply) li.append(el('div', 'said', `Claude: ${item.reply}`));
  if (item.why) li.append(el('div', 'said', item.why));
  if (item.state === 'done' && item.before && item.after) {
    const card = el('div', 'change');
    const shots = el('div', 'shots');
    for (const [label, which] of [
      ['Before', 'before'],
      ['After', 'after'],
    ]) {
      const figure = el('figure');
      const link = el('button', 'shot');
      link.type = 'button';
      link.title = `Open the ${which} picture`;
      const img = el('img');
      img.alt = `The page ${which} it ran`;
      laterPicture(item.id, which).then((url) => {
        if (url) img.src = url;
      });
      link.onclick = async () => {
        const url = await laterPicture(item.id, which);
        if (url) chrome.tabs.create({ url });
      };
      link.append(img);
      figure.append(link, el('figcaption', null, label));
      shots.append(figure);
    }
    card.append(shots);
    li.append(card);
  }
  const row = el('div', 'later-row');
  const button = (text, title, onclick) => {
    const b = el('button', 'small', text);
    b.type = 'button';
    b.title = title;
    b.onclick = () => onclick(b);
    return b;
  };
  if (item.state === 'waiting') {
    row.append(el('span', 'later-files', ''));
    row.append(button('Remove', 'Drop it from the queue', (b) => laterAction('remove', item, b)));
    row.append(button('Run now', 'Send it to Claude now', (b) => laterAction('run', item, b)));
  } else if (item.state === 'done' || item.state === 'stopped') {
    const changed = item.changed ?? [];
    row.append(
      el(
        'span',
        'later-files',
        item.undone
          ? `Undone. ${names(changed)} put back.`
          : changed.length
            ? `Changed ${names(changed)}`
            : 'No files changed',
      ),
    );
    if (item.state === 'done' && !item.after && item.url) {
      row.append(button('See it', 'Open the page it was about', () => seeLater(item)));
    }
    if (changed.length && !item.undone && item.checkpoints?.after) {
      row.append(
        button('Undo', 'Put these files back as they were before it ran', (b) =>
          laterAction('undo', item, b),
        ),
      );
    }
    row.append(button('Clear', 'Take it off this list', (b) => laterAction('remove', item, b)));
  }
  if (row.childElementCount) li.append(row);
  return li;
}

const laterPictures = new Map();
function laterPicture(id, which) {
  const key = `${state.port}:${id}:${which}`;
  if (!laterPictures.has(key)) {
    laterPictures.set(
      key,
      fetch(`${base()}/later/shots/${id}/${which}`, { headers: HEADERS })
        .then((res) => (res.ok ? res.blob() : null))
        .then((blob) => (blob ? URL.createObjectURL(blob) : null))
        .catch(() => null),
    );
  }
  return laterPictures.get(key);
}

async function laterAction(action, item, button) {
  button.disabled = true;
  showError('');
  try {
    const res = await fetch(`${base()}/later/${action}`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({ id: item.id }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      if (action === 'run' && body.n) {
        state.lastSentTab = state.tab?.id ?? null;
        state.sentTabs.set(body.n, samePage(state.tab?.url, item.url) ? state.tab.id : -1);
      }
      if (action === 'undo') reloadPage();
    } else if (body.error === 'changed-since') {
      showError(`${names(body.files)} changed again since, so Undo would lose that.`);
    } else {
      showError("That didn't work. Is the terminal still open?");
    }
  } catch {
    showError("That didn't reach the session. Is the terminal still open?");
  }
  await checkLater();
}

// Open the page a finished item was about; if it ran in this session, the "after" is taken there.
async function seeLater(item) {
  if (!state.tab) return;
  await chrome.tabs.update(state.tab.id, { url: item.url });
  if (item.n && state.events.some((e) => e.type === 'feedback' && e.n === item.n)) {
    state.sentTabs.set(item.n, state.tab.id);
    afterShot(item.n);
  }
}

async function answer(requestId, behavior) {
  try {
    await fetch(`${base()}/permission`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({ requestId, behavior }),
    });
  } catch {
    showError("That didn't reach the session.");
  }
}

// --- Rendering --------------------------------------------------------------------------------
function showError(text) {
  $('error').textContent = text;
  $('error').hidden = !text;
}

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

const clock = (at) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();

// The thread is rebuilt only when its events change, and only messages that are new since the last
// build rise in. It used to be rebuilt on every scan (each 4 s), which replayed the entrance of
// every message: the thread looked like it kept reloading.
const drawn = { key: '', maxId: 0 };

function renderThread() {
  const thread = $('thread');
  const key = `${state.port}:${state.pid}:${state.events.map((e) => e.id).join(',')}`;
  if (key === drawn.key) return;
  const sameThread = drawn.key.startsWith(`${state.port}:${state.pid}:`);
  const seenUpTo = sameThread ? drawn.maxId : Number.POSITIVE_INFINITY;
  drawn.key = key;
  drawn.maxId = state.events.reduce((max, e) => Math.max(max, e.id), 0);
  const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 60;
  const answered = new Map(
    state.events.filter((e) => e.type === 'permission_answered').map((e) => [e.requestId, e]),
  );
  const lastReply = state.events.findLast((e) => e.type === 'reply')?.id ?? 0;
  // For each piece of feedback: its last reply, and the latest of each kind of event about it.
  const about = new Map();
  for (const event of state.events) {
    if (!event.n) continue;
    const entry = about.get(event.n) ?? {};
    entry[event.type] = event;
    about.set(event.n, entry);
  }
  const nodes = [];
  for (const event of state.events) {
    if (event.type === 'feedback') {
      const msg = el('div', 'msg mine');
      msg.dataset.id = event.id;
      if (event.later)
        msg.append(el('span', 'later-note', 'Sent as Later · ran while you were away'));
      for (const [index, item] of event.items.entries()) {
        const line = el('div', 'pinline');
        line.append(el('span', 'num', String(item.n ?? index + 1)));
        const body = el('span');
        body.append(document.createTextNode(item.note || 'This one'));
        body.append(el('span', 'el', pinLabel(item)));
        if (item.source) body.append(el('span', 'el file', item.source));
        line.append(body);
        msg.append(line);
      }
      if (event.note) msg.append(el('div', 'overall', event.note));
      const extra = event.page ? whatElse(event.page) : '';
      if (extra) msg.append(el('div', 'extras', `With ${extra}`));
      nodes.push(msg);
    } else if (event.type === 'reply') {
      const msg = el('div', 'msg claude', event.text);
      msg.dataset.id = event.id;
      const skipped = state.skippedReloads.get(event.id);
      if (skipped) {
        const hint =
          skipped === 'pins'
            ? 'Send your pins, then reload the page to see it.'
            : 'Reload the page to see it.';
        msg.append(el('span', 'reload-hint', hint));
      }
      msg.append(el('span', 'meta', `Claude · ${clock(event.at)}`));
      nodes.push(msg);
      const entry = event.n ? about.get(event.n) : null;
      if (entry?.reply?.id === event.id) {
        const card = changeCard(event.n, entry);
        if (card) nodes.push(card);
      }
    } else if (event.type === 'permission') {
      const done = answered.get(event.requestId);
      const card = el('div', 'ask');
      card.dataset.id = event.id;
      card.append(el('h2', null, `Claude wants to use ${event.tool}`));
      if (event.later) card.append(heldNote(event.later));
      if (event.description) card.append(el('div', null, event.description));
      if (done) {
        card.append(
          el('div', 'done', done.behavior === 'allow' ? 'You allowed it.' : 'You said no.'),
        );
      } else if (event.id < lastReply) {
        card.append(el('div', 'done', 'Answered in the terminal.'));
      } else {
        if (event.preview) card.append(el('pre', null, event.preview));
        const row = el('div', 'row');
        const deny = el('button', 'deny', 'Not now');
        const allow = el('button', 'allow', 'Allow');
        deny.type = 'button';
        allow.type = 'button';
        deny.onclick = () => answer(event.requestId, 'deny');
        allow.onclick = () => answer(event.requestId, 'allow');
        row.append(deny, allow);
        card.append(row);
      }
      nodes.push(card);
    }
  }
  thread.replaceChildren(...nodes);
  for (const node of nodes) {
    if (Number(node.dataset.id) > seenUpTo) node.classList.add('fresh');
  }
  if (atBottom) thread.scrollTop = thread.scrollHeight;
}

// On a permission card raised while a Later item ran on its own: which item, and, when the guard
// held the call, why. Claude Code's prompt carries only Claude's description, so the server adds it.
function heldNote({ note, why }) {
  const box = el('div', 'held');
  box.append(
    el(
      'div',
      null,
      why
        ? `In the Loop held this while you were away, for the Later item “${note}”.`
        : `This came up while you were away, during the Later item “${note}”.`,
    ),
  );
  // The reason is written for the terminal, which shows `npm` as code; here it's plain text.
  const plain = why.replaceAll('`', '');
  if (plain) box.append(el('div', 'why', `${plain.charAt(0).toUpperCase()}${plain.slice(1)}.`));
  return box;
}

// "src/components/Hero.tsx:12" for a pin's row: the path inside the session's folder, shortened
// from the left when it is long, since the file name is the part people read.
function fileLabel(source) {
  if (!source?.file) return '';
  const cwd = (current()?.cwd ?? '').replace(/\/$/, '');
  let file = source.file;
  if (cwd && file.startsWith(`${cwd}/`)) file = file.slice(cwd.length + 1);
  const parts = file.split('/');
  if (file.length > 36 && parts.length > 2) file = `…/${parts.slice(-2).join('/')}`;
  return source.line ? `${file}:${source.line}` : file;
}

// Under the last reply to a piece of feedback: the page before and after, which files changed,
// and Undo. Each part shows only once there is something to show.
function changeCard(n, entry) {
  const beforeName = entry.feedback?.before;
  const afterName = entry.after?.shot;
  const change = entry.change?.files?.length ? entry.change : null;
  const undone = entry.undone;
  if (!change && !(beforeName && afterName)) return null;
  const card = el('div', 'change');
  card.dataset.id = `${entry.reply.id}c`;
  if (beforeName && afterName) {
    const shots = el('div', 'shots');
    for (const [label, name, at] of [
      ['Before', beforeName, entry.feedback.id],
      ['After', afterName, entry.after.id],
    ]) {
      const figure = el('figure');
      const link = el('button', 'shot');
      link.type = 'button';
      link.title = `Open the ${label.toLowerCase()} picture`;
      const img = el('img');
      img.alt = `The page ${label.toLowerCase()} the change`;
      picture(name, at).then((url) => {
        if (url) img.src = url;
      });
      link.onclick = async () => {
        const url = await picture(name, at);
        if (url) chrome.tabs.create({ url });
      };
      link.append(img);
      figure.append(link, el('figcaption', null, label));
      shots.append(figure);
    }
    card.append(shots);
  }
  if (change) {
    const row = el('div', 'row');
    if (undone) {
      row.append(el('span', 'files', `Undone. ${names(undone.files, undone.count)} put back.`));
    } else {
      const files = el('span', 'files', `Changed ${names(change.files, change.count)}`);
      files.title = change.files.join('\n');
      const button = el('button', 'undo', 'Undo');
      button.type = 'button';
      button.title = 'Put these files back as they were before this feedback';
      button.onclick = () => undo(n, button);
      row.append(files, button);
    }
    card.append(row);
  }
  return card;
}

// What a pin is, in the list: the element, the selected words, or the region's size.
function pinLabel(pin) {
  if (pin.kind === 'text') return `“${pin.text}”`;
  if (pin.kind === 'region') {
    const size = pin.rect ? `${pin.rect.width}×${pin.rect.height}` : '';
    return ['Region', size].filter(Boolean).join(' ');
  }
  return [pin.tag, pin.text].filter(Boolean).join(' · ');
}

function renderPins() {
  const list = $('pins');
  // Keep the inputs the person is typing in: only rebuild when the set of pins changed, or a
  // pin's file came back.
  const ids = state.pins.map((pin) => `${pin.id}${pin.source ? '+' : ''}`).join(',');
  if (list.dataset.ids === ids) return;
  list.dataset.ids = ids;
  list.replaceChildren(
    ...state.pins.map((pin) => {
      const row = el('li');
      const input = el('input');
      input.value = pin.note;
      input.placeholder = 'What should change?';
      input.oninput = () => {
        pin.note = input.value;
      };
      const remove = el('button', 'remove', '×');
      remove.type = 'button';
      remove.title = 'Remove this pin';
      remove.onclick = () => {
        state.pins = state.pins.filter((candidate) => candidate.id !== pin.id);
        if (state.pins.length === 0) state.pinCount = 0;
        syncNumbers();
        render();
      };
      row.append(el('span', 'num', String(pin.n)), el('span', 'what', pinLabel(pin)), remove);
      const file = fileLabel(pin.source);
      if (file) {
        const where = el('span', 'file', file);
        where.title = pin.source.file;
        row.append(where);
      }
      row.append(input);
      return row;
    }),
  );
}

function render() {
  const session = current();
  $('empty').hidden = Boolean(session);
  $('thread').hidden = !session;
  $('composer').hidden = !session;
  $('session').hidden = !session;
  if (!session) {
    $('session-menu').hidden = true;
    return;
  }
  $('session-name').textContent = session.name;
  $('session').title = session.cwd;
  renderThread();
  renderPins();
  $('point').setAttribute('aria-pressed', String(state.pointing));
  $('point-text').textContent = state.pointing ? 'Click or drag' : 'Point';
  $('send').disabled = state.sending || (!$('note').value.trim() && state.pins.length === 0);
  $('later-send').disabled = $('send').disabled;
  const extras = extrasText();
  $('extras').hidden = !extras;
  $('extras').textContent = extras;
  const status = workStatus();
  $('status').hidden = !status;
  if (status) $('status-text').textContent = status;
}

// "2 console errors, 1 failed request and a phone-width picture": what goes to Claude with the
// pins besides the notes, said before Send. Also used for a sent message in the thread.
function whatElse({ errors = 0, requests = 0, phone = false }) {
  const parts = [];
  if (errors) parts.push(`${errors} console error${errors === 1 ? '' : 's'}`);
  if (requests) parts.push(`${requests} failed request${requests === 1 ? '' : 's'}`);
  if (phone) parts.push('a phone-width picture');
  if (parts.length < 2) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

function extrasText() {
  if (state.pins.length === 0) return '';
  const list = whatElse({
    errors: state.known?.errors.length ?? 0,
    requests: state.known?.requests.length ?? 0,
    phone: phoneWanted(state.tab),
  });
  return list ? `Goes with it: ${list}` : '';
}

// What the status line under the thread says, or '' when Claude is idle. The session reports
// its real state (bin/hook.mjs); a session started by an older `loop` doesn't, and then the
// panel can only go by its own last send.
function workStatus() {
  const work = state.work;
  if (work?.known) {
    if (!work.busy) return '';
    if (work.queued) return 'Claude reads yours when it finishes this';
    return work.by === 'terminal' ? 'Claude is working in the terminal' : 'Claude is on it';
  }
  const last = state.events.findLast((e) => e.type === 'feedback' || e.type === 'reply');
  const waiting = last?.type === 'feedback' && Date.now() - last.at < 15 * 60 * 1000;
  return waiting ? 'Claude is on it' : '';
}

function renderMenu() {
  const menu = $('session-menu');
  menu.replaceChildren(
    ...state.sessions.map((session) => {
      const button = el('button');
      button.type = 'button';
      button.setAttribute('aria-current', String(session.port === state.port));
      button.append(el('b', null, session.name), el('small', null, session.cwd));
      button.onclick = () => {
        menu.hidden = true;
        if (session.port !== state.port) connect(session.port);
      };
      return button;
    }),
  );
}

// --- Wiring -----------------------------------------------------------------------------------
$('session').onclick = () => {
  renderMenu();
  $('session-menu').hidden = !$('session-menu').hidden;
};
document.addEventListener('click', (event) => {
  if (!event.target.closest('#session, #session-menu')) $('session-menu').hidden = true;
});
$('point').onclick = () => setPointing(!state.pointing);
$('send').onclick = () => send();
$('later-send').onclick = () => send(true);
$('later-bar').onclick = () => {
  state.laterOpen = !state.laterOpen;
  renderLater();
};
$('later-auto').onchange = async () => {
  try {
    await fetch(`${base()}/later/settings`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({ auto: $('later-auto').checked }),
    });
  } catch {
    showError("That didn't reach the session.");
  }
  checkLater();
};
$('note').oninput = () => render();
// Hold ⌥ in the composer to say the note, as in the note on the page: { timer, on }.
let composerHold = null;
const letGo = () => {
  if (!composerHold) return;
  clearTimeout(composerHold.timer);
  if (composerHold.on && listening.to === 'panel') stopListening();
  composerHold = null;
  $('composer').classList.remove('listening');
};
$('note').onkeyup = (event) => {
  if (event.key === 'Alt') letGo();
};
$('note').onblur = letGo;
$('note').onkeydown = (event) => {
  if (event.key === 'Alt') {
    if (event.repeat || composerHold) return;
    const hold = { on: false };
    hold.timer = setTimeout(async () => {
      hold.on = true;
      $('composer').classList.add('listening');
      const started = await startListening('panel');
      if (started.error) {
        $('composer').classList.remove('listening');
        showError(started.error);
      } else showError('');
    }, 250);
    composerHold = hold;
    return;
  }
  // ⌥ with another key is a typed character, not a hold.
  if (composerHold && !composerHold.on) {
    clearTimeout(composerHold.timer);
    composerHold = null;
  }
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    send(event.shiftKey);
  }
};
$('review').onclick = () => {
  if (!state.port) return;
  chrome.tabs.create({ url: chrome.runtime.getURL(`review.html?port=${state.port}`) });
};
// A review written in the background after the session started shows up within the minute.
setInterval(() => {
  if (state.port) {
    checkReview();
    // "starts in 4 min" counts down.
    checkLater();
  }
}, 60_000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.port) checkReview();
});

$('copy').onclick = async () => {
  await navigator.clipboard.writeText('loop');
  $('copied').textContent = 'copied';
  setTimeout(() => {
    $('copied').textContent = 'copy';
  }, 1500);
};
$('reload').onchange = () => chrome.storage.local.set({ reload: $('reload').checked });

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === 'loop:toggle-point') {
    setPointing(!state.pointing);
  } else if (message.type === 'loop:hovering') {
    // One frame's picker took the outline: the tab's other frames drop theirs.
    if (sender.tab?.id === state.tab?.id) toTab(message);
  } else if (message.type === 'loop:talk') {
    if (sender.tab?.id !== state.tab?.id) return;
    if (!message.on) {
      if (listening.to === 'page') stopListening();
      return;
    }
    startListening('page').then(respond);
    return true;
  } else if (message.type === 'loop:stop') {
    if (sender.tab?.id === state.tab?.id) setPointing(false);
  } else if (message.type === 'loop:picked') {
    if (sender.tab?.id !== state.tab?.id || !current()) return;
    // The session takes twelve pins in one go; say so here, not after Send.
    if (state.pins.length >= MAX_PINS) {
      respond({ full: true });
      return;
    }
    // A pin keeps its number even if an earlier one is removed, because the number is already
    // drawn in the screenshots taken so far.
    state.pinCount += 1;
    state.pins.push({ ...message.item, n: state.pinCount });
    respond({ n: state.pinCount });
    render();
    onPicked(message.item, message.sendNow, sender.frameId);
  }
});

chrome.tabs.onActivated.addListener(async ({ windowId }) => {
  // Another window (the microphone ask, a second Chrome window) leaves this one's page as it is.
  if (state.tab && windowId !== state.tab.windowId) return;
  if (state.pointing) await setPointing(false);
  await refreshTab();
});
chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  if (tabId !== state.tab?.id) return;
  if (change.status === 'loading' && state.pointing) {
    // The page reloaded, so its picker and pins are gone.
    state.pointing = false;
    state.pins = [];
    state.pinCount = 0;
    render();
  }
  if (change.url || change.status === 'complete') await refreshTab();
});

const stored = await chrome.storage.local.get('reload');
$('reload').checked = stored.reload !== false;
await refreshTab();
await scan();
setInterval(() => {
  scan();
  // What the composer says goes with the pins follows the page as it logs more.
  if (state.pins.length > 0 && !state.sending) refreshKnown();
  else render();
}, 4000);
