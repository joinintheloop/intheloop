// Lists the sample events by weekend, from the sources that are switched on (kept in this browser).
const KEY = 'event-finder.sources.v1';
const off = new Set(JSON.parse(localStorage.getItem(KEY) || '[]'));
const byId = Object.fromEntries(window.SOURCES.map((s) => [s.id, s]));

const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) n.append(k);
  return n;
};

/** The coming Saturday (today, if it's Saturday; yesterday's, if it's Sunday). */
function saturday() {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  const dow = d.getDay();
  d.setDate(d.getDate() + (dow === 0 ? -1 : 6 - dow));
  return d;
}
const fmt = (d, o) => d.toLocaleDateString(undefined, o);

function render() {
  const sat = saturday();
  const box = document.getElementById('weekends');
  const jump = document.getElementById('jump');
  box.replaceChildren();
  jump.replaceChildren();
  const names = ['This weekend', 'Next weekend', 'In two weeks'];
  names.forEach((name, w) => {
    const start = new Date(sat);
    start.setDate(sat.getDate() + w * 7);
    const sun = new Date(start);
    sun.setDate(start.getDate() + 1);
    const id = `w${w}`;
    const section = el('section', { className: 'weekend', id });
    section.append(el('div', { className: 'weekend-h' },
      el('h2', { textContent: name }),
      el('span', { textContent: `${fmt(start, { month: 'short', day: 'numeric' })}–${fmt(sun, { day: 'numeric' })}` })));
    let any = false;
    for (const [label, offset] of [['Saturday', 0], ['Sunday', 1]]) {
      const evs = window.EVENTS.filter((e) => e.day === w * 7 + offset && !off.has(e.source));
      if (!evs.length) continue;
      any = true;
      section.append(el('p', { className: 'day', textContent: label }));
      const list = el('div', { className: 'events' });
      for (const e of evs) {
        const s = byId[e.source];
        const card = el('article', { className: 'event' },
          el('p', { className: 'time' }, e.time, ...(e.end ? [el('small', { textContent: `to ${e.end}` })] : [])),
          el('div', {},
            el('h3', { textContent: e.title }),
            el('p', { textContent: e.where }),
            el('div', { className: 'meta' },
              el('span', { className: 'chip' }, el('i'), s.name),
              ...(e.free ? [el('span', { className: 'free', textContent: 'Free' })] : []))));
        card.style.setProperty('--tone', s.tone);
        list.append(card);
      }
      section.append(list);
    }
    if (!any) section.append(el('p', { className: 'empty', textContent: 'Nothing from your sources yet. Turn one on below, or add your own.' }));
    box.append(section);
    jump.append(el('a', { href: `#${id}`, textContent: name }));
  });
  jump.append(el('a', { href: '#sources', textContent: 'Sources' }));

  const feeds = document.getElementById('feeds');
  feeds.replaceChildren();
  for (const s of window.SOURCES) {
    const on = !off.has(s.id);
    const b = el('button', { type: 'button', className: 'feed' },
      el('i'),
      el('span', {}, s.name, el('small', { textContent: s.about })),
      el('span', { className: 'switch' }));
    b.style.setProperty('--tone', s.tone);
    b.setAttribute('aria-pressed', String(on));
    b.onclick = () => {
      if (on) off.add(s.id);
      else off.delete(s.id);
      localStorage.setItem(KEY, JSON.stringify([...off]));
      render();
    };
    feeds.append(el('li', {}, b));
  }
}
render();
