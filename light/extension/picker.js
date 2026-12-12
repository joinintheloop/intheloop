// In the Loop for Chrome's picker. Injected into every frame of the tab when the person presses Point: hover
// outlines what is under the pointer, a click pins it and asks for a note, right there on the page.
// A drag pins a region instead, and text selected before Point is pressed pins that text. In the
// note, holding ⌥ has the panel listen and write down what the person says (ADR-140).
// Everything it draws lives in a closed shadow root, so the page's styles and ours never mix.
(() => {
  if (window.__loopPicker) return;
  window.__loopPicker = true;

  const SAGE = '#2f6f62';
  const AMBER = '#e0a422';
  const INK = '#17201d';
  const PAPER = '#fffdf9';
  // The phone-width picture: an iPhone's width in CSS pixels.
  const PHONE = 390;

  let active = false;
  let hovered = null;
  // What the open note is about: { el, kind, rect(), label, range?, region? }.
  let editing = null;
  // A press that may turn into a drag: { x, y, moved }.
  let drag = null;
  // When the last drag ended: the click that follows it isn't a pick.
  let draggedAt = 0;
  // Holding ⌥ in the note: { timer, on, typed, ending }. It lasts until the panel's last words
  // land, after the key is let go.
  let talk = null;
  // True from the moment a pin is placed until the panel has taken its picture, so the picture
  // shows the pin and nothing else of ours.
  let capturing = false;
  const pins = new Map();

  const host = document.createElement('loop-ui');
  host.style.cssText =
    'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      * { box-sizing: border-box; }
      .hover { position: fixed; border: 2px solid ${SAGE}; background: rgb(47 111 98 / 0.1);
        border-radius: 4px; display: none; transition: all 60ms ease-out; }
      .region { position: fixed; border: 2px dashed ${SAGE}; background: rgb(47 111 98 / 0.08);
        border-radius: 4px; display: none; }
      .label { position: fixed; display: none; font: 600 11px/1 ui-sans-serif, system-ui, sans-serif;
        color: ${PAPER}; background: ${SAGE}; padding: 5px 7px; border-radius: 6px;
        white-space: nowrap; max-width: 320px; overflow: hidden; text-overflow: ellipsis; }
      .pin { position: fixed; border: 2px solid ${AMBER}; border-radius: 4px;
        box-shadow: 0 0 0 1px rgb(23 32 29 / 0.35); }
      .badge { position: absolute; top: -12px; left: -12px; min-width: 24px; height: 24px;
        padding: 0 6px; border-radius: 12px; background: ${AMBER}; color: ${INK};
        font: 700 13px/24px ui-sans-serif, system-ui, sans-serif; text-align: center;
        box-shadow: 0 1px 4px rgb(23 32 29 / 0.4); }
      .note { position: fixed; width: 300px; max-width: calc(100vw - 16px); pointer-events: auto;
        background: ${PAPER}; color: ${INK}; border-radius: 14px; padding: 12px;
        box-shadow: 0 12px 40px rgb(23 32 29 / 0.28), 0 0 0 1px rgb(23 32 29 / 0.1);
        font: 14px/1.4 ui-sans-serif, system-ui, sans-serif; display: none; }
      .note .what { font-size: 11px; font-weight: 600; color: ${SAGE}; margin-bottom: 8px;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .note textarea { width: 100%; min-height: 64px; resize: none; border: 1px solid #d5dbd4;
        border-radius: 9px; padding: 8px 10px; font: inherit; color: inherit; background: #fff;
        outline: none; display: block; }
      .note textarea:focus { border-color: ${SAGE}; box-shadow: 0 0 0 3px rgb(47 111 98 / 0.18); }
      .note.listening textarea { border-color: ${AMBER}; box-shadow: 0 0 0 3px rgb(224 164 34 / 0.28); }
      .note .talk { display: none; align-items: center; gap: 6px; margin-top: 8px; font-size: 12px;
        font-weight: 600; color: ${INK}; }
      .note.listening .talk { display: flex; }
      .note .talk i { width: 8px; height: 8px; border-radius: 4px; background: ${AMBER};
        animation: beat 900ms ease-in-out infinite; }
      @keyframes beat { 50% { transform: scale(1.6); opacity: 0.5; } }
      .note .row { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
      .note .hint { flex: 1; font-size: 11px; color: #66726d; }
      .note button { font: 600 12px/1 ui-sans-serif, system-ui, sans-serif; border: 0;
        border-radius: 8px; padding: 8px 11px; cursor: pointer; }
      .note .add { background: #e7efe9; color: ${INK}; }
      .note .send { background: ${SAGE}; color: ${PAPER}; }
      .note .error { color: #a23b2a; font-size: 12px; margin-top: 8px; display: none; }
      .phone { position: fixed; inset: 0; background: #e9e4da; display: none; }
      .phone iframe { position: absolute; top: 0; bottom: 0; width: ${PHONE}px; height: 100%;
        border: 0; background: #fff; }
    </style>
    <div class="hover"></div>
    <div class="region"></div>
    <div class="label"></div>
    <div class="pins"></div>
    <div class="note">
      <div class="what"></div>
      <textarea placeholder="What should change? Hold ⌥ to say it."></textarea>
      <div class="talk"><i></i><span>Listening. Let go of ⌥ when you're done.</span></div>
      <div class="error">Open the In the Loop side panel first.</div>
      <div class="row">
        <span class="hint">↵ pin it · ⌘↵ send now</span>
        <button class="add" type="button">Pin</button>
        <button class="send" type="button">Send</button>
      </div>
    </div>
    <div class="phone"></div>`;
  const hoverBox = root.querySelector('.hover');
  const regionBox = root.querySelector('.region');
  const label = root.querySelector('.label');
  const pinLayer = root.querySelector('.pins');
  const note = root.querySelector('.note');
  const noteWhat = root.querySelector('.what');
  const noteText = root.querySelector('textarea');
  const noteError = root.querySelector('.error');
  const phoneLayer = root.querySelector('.phone');

  const mount = () => {
    if (!host.isConnected) document.documentElement.appendChild(host);
  };

  const clip = (value, max) => {
    const text = String(value ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    return text.length > max ? `${text.slice(0, max)}…` : text;
  };

  const plainClass = (name) => /^[A-Za-z_][\w-]*$/.test(name);

  function cssPath(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement && parts.length < 6) {
      if (node.id && plainClass(node.id)) {
        try {
          if (document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
            parts.unshift(`#${node.id}`);
            break;
          }
        } catch {
          // Fall through to the tag.
        }
      }
      let part = node.localName;
      const classes = [...node.classList].filter(plainClass).slice(0, 2);
      if (classes.length) part += `.${classes.join('.')}`;
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((child) => child.localName === node.localName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ');
  }

  // What the person sees, which is what they'll call it: rendered text, not hidden markup.
  // biome-ignore lint/performance/useDomNodeTextContent: textContent includes text that isn't shown
  const shownText = (el) => el.innerText ?? '';

  function shortName(el) {
    const classes = [...el.classList].filter(plainClass).slice(0, 2);
    return el.localName + (classes.length ? `.${classes.join('.')}` : '');
  }

  // Where the element lives. An artifact renders in a sandboxed srcdoc frame, whose own address
  // (about:srcdoc) says nothing, so name the nearest framing origin too.
  function frameUrl() {
    if (window === window.top || /^https?:/.test(location.href)) return location.href;
    const outer = [...(location.ancestorOrigins ?? [])].find((origin) => origin !== 'null');
    return outer ? `${location.href} inside ${outer}` : location.href;
  }

  function describe(el) {
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const hints = [];
    for (const name of ['id', 'data-testid', 'data-component', 'role', 'aria-label', 'name']) {
      const value = el.getAttribute(name);
      if (value) hints.push(`${name}="${clip(value, 60)}"`);
    }
    for (const name of ['href', 'src', 'alt', 'placeholder']) {
      const value = el.getAttribute(name);
      if (value) hints.push(`${name}="${clip(value, 100)}"`);
    }
    const owner = el.parentElement?.closest('[data-testid],[data-component],[id]');
    if (owner) hints.push(`inside ${shortName(owner)}${owner.id ? `#${owner.id}` : ''}`);
    return {
      tag: el.localName,
      text: clip(shownText(el) || el.value || el.getAttribute('alt') || '', 160),
      selector: cssPath(el),
      url: frameUrl(),
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      styles: [
        `font ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily.split(',')[0].trim()}`,
        `color ${cs.color}`,
        `background ${cs.backgroundColor}`,
        `padding ${cs.padding}`,
        `radius ${cs.borderRadius}`,
        `display ${cs.display}`,
      ].join('; '),
      hints: hints.join(' '),
      html: clip(el.cloneNode(false).outerHTML, 400),
    };
  }

  const place = (box, rect) => {
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  };

  function showHover(el) {
    hovered = el;
    if (!el) {
      hoverBox.style.display = 'none';
      label.style.display = 'none';
      return;
    }
    const rect = el.getBoundingClientRect();
    place(hoverBox, rect);
    hoverBox.style.display = 'block';
    label.textContent = `${shortName(el)}  ${Math.round(rect.width)}×${Math.round(rect.height)}`;
    label.style.display = 'block';
    label.style.left = `${Math.max(4, rect.left)}px`;
    label.style.top = `${rect.top > 30 ? rect.top - 26 : rect.bottom + 6}px`;
  }

  function drawPins() {
    for (const pin of pins.values()) {
      const rect = pin.rect();
      if (!rect) {
        pin.box.style.display = 'none';
        continue;
      }
      pin.box.style.display = 'block';
      place(pin.box, rect);
    }
  }

  // Where a pin is now: an element and selected text follow the page as it scrolls and moves; a
  // region stays where it was drawn on the page.
  function pinRect(about) {
    if (about.kind === 'region') {
      const r = about.region;
      const left = r.x - scrollX;
      const top = r.y - scrollY;
      return {
        left,
        top,
        width: r.width,
        height: r.height,
        right: left + r.width,
        bottom: top + r.height,
      };
    }
    if (!about.el.isConnected) return null;
    if (about.range) {
      const rect = about.range.getBoundingClientRect();
      // Re-rendered under the note (a dev reload): the words' element stands in.
      return rect.width || rect.height ? rect : about.el.getBoundingClientRect();
    }
    return about.el.getBoundingClientRect();
  }

  function addPin(id, about, n) {
    const box = document.createElement('div');
    box.className = 'pin';
    const badge = document.createElement('div');
    badge.className = 'badge';
    badge.textContent = String(n);
    box.appendChild(badge);
    pinLayer.appendChild(box);
    pins.set(id, { rect: () => pinRect(about), box, badge });
    drawPins();
  }

  function elementAbout(el) {
    const shown = clip(shownText(el), 40);
    return { el, kind: 'element', label: shortName(el) + (shown ? ` · ${shown}` : '') };
  }

  // The element that holds all of a box: the nearest one that contains what is under each of its
  // corners and its middle. Our own layer lets the pointer through, so it is never the answer.
  function holderOf(r) {
    const inset = 3;
    const points = [
      [r.x + r.width / 2, r.y + r.height / 2],
      [r.x + inset, r.y + inset],
      [r.x + r.width - inset, r.y + inset],
      [r.x + inset, r.y + r.height - inset],
      [r.x + r.width - inset, r.y + r.height - inset],
    ];
    let holder = null;
    for (const [x, y] of points) {
      const el = document.elementFromPoint(x, y);
      if (!el || el === host) continue;
      if (!holder) holder = el;
      while (holder && !holder.contains(el)) holder = holder.parentElement;
    }
    return holder ?? document.body;
  }

  // What a region takes in, as the person sees it: up to eight things that sit mostly inside it.
  function covered(holder, r) {
    const found = [];
    // Mostly inside: a box drawn by hand rarely clears every edge of what it means.
    const inside = (rect) => {
      if (rect.width <= 0 || rect.height <= 0) return false;
      const w = Math.min(rect.right, r.x + r.width) - Math.max(rect.left, r.x);
      const h = Math.min(rect.bottom, r.y + r.height) - Math.max(rect.top, r.y);
      return w > 0 && h > 0 && (w * h) / (rect.width * rect.height) >= 0.6;
    };
    const candidates = holder.querySelectorAll(
      'h1,h2,h3,h4,h5,h6,p,a,button,img,svg,input,select,textarea,label,li,figure,video,canvas',
    );
    for (const el of [...candidates].slice(0, 600)) {
      if (found.length >= 8) break;
      if (!inside(el.getBoundingClientRect())) continue;
      // An element inside one already listed says nothing new.
      if (found.some((other) => other.contains(el))) continue;
      found.push(el);
    }
    return found.map((el) => {
      const text = clip(
        shownText(el) || el.getAttribute('alt') || el.getAttribute('aria-label'),
        40,
      );
      return text ? `${el.localName} "${text}"` : el.localName;
    });
  }

  function regionAbout(r) {
    const holder = holderOf(r);
    const region = { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
    return {
      el: holder,
      kind: 'region',
      region,
      covers: covered(holder, r),
      label: `Region ${Math.round(r.width)}×${Math.round(r.height)}`,
    };
  }

  // Text the person selected before pressing Point, as a pin: the words and where they sit.
  function selectionAbout() {
    const selection = getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const quote = selection.toString().replace(/\s+/g, ' ').trim();
    if (!quote) return null;
    const range = selection.getRangeAt(0).cloneRange();
    let el = range.commonAncestorContainer;
    if (el.nodeType !== 1) el = el.parentElement;
    if (!el || el === host || host.contains(el)) return null;
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) return null;
    return { el, kind: 'text', range, quote, label: `Text · “${clip(quote, 40)}”` };
  }

  function openNote(about) {
    stopTalk();
    editing = about;
    showHover(null);
    regionBox.style.display = 'none';
    const rect = pinRect(about);
    place(hoverBox, rect);
    hoverBox.style.display = 'block';
    noteWhat.textContent = about.label;
    noteText.value = '';
    noteError.style.display = 'none';
    note.style.display = 'block';
    const height = note.offsetHeight;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - note.offsetWidth - 8);
    const below = rect.bottom + 10;
    const top =
      below + height < window.innerHeight
        ? below
        : Math.max(8, Math.min(rect.top - height - 10, window.innerHeight - height - 8));
    note.style.left = `${left}px`;
    note.style.top = `${top}px`;
    noteText.focus();
  }

  function closeNote() {
    stopTalk();
    editing = null;
    note.style.display = 'none';
    hoverBox.style.display = 'none';
  }

  const wholePage = (about) =>
    about.kind === 'region' &&
    (about.el === document.body || about.el === document.documentElement);

  // The pin as the panel sends it: the element's description, and for a region or selected text
  // what sets it apart from the element that holds it.
  function itemFor(about) {
    const item = describe(about.el);
    if (about.kind === 'text') {
      const rect = pinRect(about);
      item.kind = 'text';
      item.text = clip(about.quote, 500);
      item.rect = {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    } else if (about.kind === 'region') {
      const r = pinRect(about);
      item.kind = 'region';
      item.text = '';
      item.covers = about.covers;
      item.rect = {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
      // A region over the whole page names no element: the box and what it covers say it.
      if (wholePage(about)) {
        item.selector = '';
        item.styles = '';
        item.html = '';
        item.hints = '';
      }
    }
    return item;
  }

  function submit(sendNow) {
    const about = editing;
    if (!about) return;
    stopTalk();
    const el = about.el;
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const item = { id, note: noteText.value.trim(), ...itemFor(about) };
    // The panel looks up which file this element comes from in the page's own world (source.js),
    // which finds it by this mark and takes the mark off again. A region over the whole page
    // names no element, so no file either.
    if (!wholePage(about)) el.setAttribute('data-loop-probe', id);
    chrome.runtime.sendMessage({ type: 'loop:picked', item, sendNow }, (answer) => {
      if (chrome.runtime.lastError || !answer?.n) {
        el.removeAttribute('data-loop-probe');
        noteError.textContent = answer?.full
          ? 'Twelve pins is a full batch. Send these first.'
          : 'Open the In the Loop side panel first.';
        noteError.style.display = 'block';
        return;
      }
      closeNote();
      // The pin marks the text now; the browser's own highlight would sit in the picture too.
      if (about.kind === 'text') getSelection()?.removeAllRanges();
      addPin(id, about, answer.n);
      capturing = true;
      setTimeout(() => {
        capturing = false;
      }, 1500);
    });
  }

  root.querySelector('.add').addEventListener('click', () => submit(false));
  root.querySelector('.send').addEventListener('click', () => submit(true));
  // Hold ⌥ (Option) on its own in the note to say it: the panel listens with Chrome's speech
  // recognition and sends back what it heard. A short hold, or ⌥ with another key (a typed
  // character), is left alone.
  const HOLD_MS = 250;
  function startTalk() {
    talk.on = true;
    talk.typed = noteText.value;
    note.classList.add('listening');
    noteError.style.display = 'none';
    chrome.runtime.sendMessage({ type: 'loop:talk', on: true }, (answer) => {
      if (chrome.runtime.lastError || !answer?.ok) {
        note.classList.remove('listening');
        talk = null;
        noteError.textContent = answer?.error ?? 'Open the In the Loop side panel first.';
        noteError.style.display = 'block';
      }
    });
  }
  // Let go of ⌥: the panel stops listening and sends what it finally heard. `drop` forgets the
  // hold altogether (the note closed or was sent).
  function stopTalk(drop = true) {
    if (!talk) return;
    clearTimeout(talk.timer);
    if (talk.on && !talk.ending) {
      chrome.runtime.sendMessage({ type: 'loop:talk', on: false }).catch(() => {});
    }
    note.classList.remove('listening');
    if (drop || !talk.on) talk = null;
    else {
      talk.ending = true;
      // The panel's last words normally come within a second; never leave ⌥ dead if they don't.
      const ending = talk;
      setTimeout(() => {
        if (talk === ending) talk = null;
      }, 4000);
    }
  }
  function heard(message) {
    if (!editing || !talk?.on) return;
    if (message.error) {
      noteError.textContent = message.error;
      noteError.style.display = 'block';
      note.classList.remove('listening');
      talk = null;
      return;
    }
    const typed = talk.typed;
    const said = String(message.text ?? '').trim();
    noteText.value = typed && said ? `${typed.trimEnd()} ${said}` : typed || said;
    if (message.done) {
      talk = null;
      noteText.focus();
    }
  }
  noteText.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Alt') {
      if (!event.repeat && !talk) {
        talk = { timer: setTimeout(startTalk, HOLD_MS), on: false, typed: '', ending: false };
      }
      return;
    }
    // ⌥ with another key is a typed character, not a hold.
    if (talk && !talk.on) {
      clearTimeout(talk.timer);
      talk = null;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit(event.metaKey || event.ctrlKey);
    } else if (event.key === 'Escape') {
      closeNote();
    }
  });
  noteText.addEventListener('keyup', (event) => {
    if (event.key === 'Alt') stopTalk(false);
  });
  for (const type of ['keyup', 'keypress', 'input']) {
    noteText.addEventListener(type, (event) => event.stopPropagation());
  }
  // Switching away mid-hold never delivers the key's release.
  window.addEventListener('blur', () => stopTalk(false));

  // The page at a phone's width, for a picture beside the desktop one: the same address in a
  // frame 390 wide over the page, with the pins drawn where they land there. The frame is
  // sandboxed without top navigation, so the page's scripts can't move the tab. It is up for the
  // moment the panel takes the picture, then gone. Null when the page can't be framed.
  async function showPhone(selectors) {
    mount();
    showHover(null);
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.left = `${Math.max(0, Math.round((window.innerWidth - PHONE) / 2))}px`;
    phoneLayer.replaceChildren(frame);
    phoneLayer.style.display = 'block';
    const loaded = new Promise((resolve) => {
      frame.addEventListener('load', () => resolve(true), { once: true });
      setTimeout(() => resolve(false), 6000);
    });
    frame.src = location.href;
    let doc = null;
    try {
      if (await loaded) doc = frame.contentDocument;
    } catch {
      // Framing refused.
    }
    if (!doc || doc.location.href === 'about:blank') {
      hidePhone();
      return null;
    }
    await Promise.race([doc.fonts?.ready, new Promise((r) => setTimeout(r, 1500))]);
    // Dev pages often render a moment after load.
    await new Promise((r) => setTimeout(r, 500));
    const found = [];
    for (const { selector, n } of selectors) {
      try {
        const el = selector && doc.querySelector(selector);
        if (el) found.push({ el, n });
      } catch {
        // A selector this page can't parse.
      }
    }
    found[0]?.el.scrollIntoView({ block: 'center', behavior: 'instant' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const at = frame.getBoundingClientRect();
    for (const { el, n } of found) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      const box = document.createElement('div');
      box.className = 'pin';
      place(box, {
        left: at.left + rect.left,
        top: at.top + rect.top,
        width: rect.width,
        height: rect.height,
      });
      const badge = document.createElement('div');
      badge.className = 'badge';
      badge.textContent = String(n);
      box.appendChild(badge);
      phoneLayer.appendChild(box);
    }
    return {
      rect: { x: at.left, y: at.top, width: at.width, height: at.height },
      viewport: window.innerWidth,
      pinned: found.length,
    };
  }

  function hidePhone() {
    phoneLayer.style.display = 'none';
    phoneLayer.replaceChildren();
  }

  const ours = (event) => event.composedPath().includes(host);
  const target = (event) => {
    const el = event.composedPath()[0];
    return el instanceof Element ? el : null;
  };

  // Each frame of the tab has its own picker, and a page never hears the pointer go into a frame
  // on another origin (an artifact's). So a picker that starts outlining says so, and the panel
  // tells the others to let go: two outlines at once read as two picks.
  const self = Math.random().toString(36).slice(2);
  const DRAG_PX = 6;
  const endDrag = () => {
    drag = null;
    regionBox.style.display = 'none';
  };
  const dragRect = (from, event) => ({
    x: Math.min(from.x, event.clientX),
    y: Math.min(from.y, event.clientY),
    width: Math.abs(event.clientX - from.x),
    height: Math.abs(event.clientY - from.y),
  });
  const onMove = (event) => {
    // A press that ended somewhere this frame didn't hear (another frame, a native drag).
    if (drag && (event.buttons & 1) === 0) endDrag();
    if (active && drag) {
      if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_PX) {
        return;
      }
      drag.moved = true;
      showHover(null);
      const r = dragRect(drag, event);
      place(regionBox, { left: r.x, top: r.y, width: r.width, height: r.height });
      regionBox.style.display = 'block';
      return;
    }
    if (!active || editing || capturing || ours(event)) return;
    const el = target(event);
    if (!el || el === hovered) return;
    if (!hovered) chrome.runtime.sendMessage({ type: 'loop:hovering', from: self }).catch(() => {});
    showHover(el);
  };
  const onClick = (event) => {
    if (!active || ours(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (capturing) return;
    // A press that moves becomes a region; one that doesn't is a click on an element.
    if (event.type === 'pointerdown' && event.button === 0) {
      drag = { x: event.clientX, y: event.clientY, moved: false };
      return;
    }
    if (event.type === 'pointerup' && drag) {
      const ended = drag;
      drag = null;
      if (ended.moved) {
        draggedAt = Date.now();
        regionBox.style.display = 'none';
        const r = dragRect(ended, event);
        if (r.width >= 8 && r.height >= 8) openNote(regionAbout(r));
      }
      return;
    }
    if (event.type !== 'click' || Date.now() - draggedAt < 400) return;
    const el = target(event);
    if (el) openNote(elementAbout(el));
  };
  const onKey = (event) => {
    if (!active || event.key !== 'Escape' || ours(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (editing) closeNote();
    else {
      // Stop here first: if the panel has closed there is nobody to tell, and the page must get
      // its clicks back.
      setActive(false);
      chrome.runtime.sendMessage({ type: 'loop:stop' }).catch(() => {});
    }
  };

  function setActive(on) {
    active = on;
    drag = null;
    regionBox.style.display = 'none';
    if (on) {
      mount();
      // Text selected before Point was pressed is what the person means.
      const selected = selectionAbout();
      if (selected) openNote(selected);
    } else {
      closeNote();
      showHover(null);
    }
  }

  // pointermove, not mousemove: cancelling pointerdown (as onClick does) stops Chrome sending mouse
  // events until the button is let go, and a drag happens in exactly that time.
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointercancel', endDrag, true);
  for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick']) {
    window.addEventListener(type, onClick, true);
  }
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', drawPins, true);
  window.addEventListener('resize', drawPins);

  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message.type === 'loop:phone') {
      // Only the tab's top frame shows the phone; frames inside it stay quiet.
      if (window !== window.top) return;
      showPhone(message.pins ?? []).then(respond, () => respond(null));
      return true;
    }
    if (message.type === 'loop:heard') heard(message);
    else if (message.type === 'loop:phone-done') hidePhone();
    else if (message.type === 'loop:mode') setActive(message.on);
    else if (message.type === 'loop:hide-hover') showHover(null);
    else if (message.type === 'loop:hovering') {
      if (message.from !== self && !editing) showHover(null);
    } else if (message.type === 'loop:pins-visible') {
      // Off for a moment while the panel takes the page's "before" picture.
      pinLayer.style.display = message.on ? '' : 'none';
      if (!message.on) showHover(null);
    } else if (message.type === 'loop:captured') {
      capturing = false;
      // If the lookup couldn't run, the mark must not stay on the page.
      for (const marked of document.querySelectorAll('[data-loop-probe]')) {
        marked.removeAttribute('data-loop-probe');
      }
    } else if (message.type === 'loop:clear') {
      for (const pin of pins.values()) pin.box.remove();
      pins.clear();
    } else if (message.type === 'loop:numbers') {
      for (const [id, pin] of pins) {
        const n = message.numbers[id];
        if (n) pin.badge.textContent = String(n);
        else {
          pin.box.remove();
          pins.delete(id);
        }
      }
    }
  });
})();
