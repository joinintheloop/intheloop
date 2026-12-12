// The morning review page (server/review.mjs writes it; the channel server serves it). Opened
// from the side panel with `?port=` naming the session of the project it reviews. Keep, Adjust
// and Undo go back to that session's server, which edits CLAUDE.md or asks Claude for the test.

const port = Number(new URLSearchParams(location.search).get('port'));
const base = `http://127.0.0.1:${port}`;
const HEADERS = { 'x-loop': 'extension', 'content-type': 'application/json' };
const $ = (id) => document.getElementById(id);
const LABEL = {
  correction: 'You corrected Claude',
  undo: 'You pressed Undo',
  interrupt: 'You stopped Claude',
  permission: 'Stopped for permission',
  'tool-error': 'A tool failed',
};
let review = null;

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
// Text with `code` in backticks, as Claude writes it, with the code set as code.
const rich = (node, text) => {
  String(text ?? '')
    .split(/`([^`]+)`/)
    .forEach((part, index) => {
      if (part) node.append(index % 2 ? el('code', '', part) : part);
    });
  return node;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

async function load() {
  try {
    const res = await fetch(`${base}/review`, { headers: HEADERS });
    review = (await res.json()).review;
  } catch {
    $('summary').textContent = 'The session that has this review has ended. Run `loop` again.';
    return;
  }
  render();
}

function render() {
  const items = $('items');
  items.replaceChildren();
  if (!review) {
    $('summary').textContent = 'No review yet.';
    items.append(
      el('p', 'empty', 'Run `loop review` in the project, or wait for the first `loop` tomorrow.'),
    );
    return;
  }
  $('project').textContent = review.cwd.split('/').filter(Boolean).at(-1) ?? 'In the Loop';
  const day = new Date(`${review.date}T12:00:00`).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  const what = review.items.length
    ? `${plural(review.items.length, 'thing')} went wrong`
    : 'Nothing went wrong';
  $('summary').textContent =
    `${day}. ${what} in ${plural(review.sessions, 'session')} and ${plural(review.prompts, 'prompt')}.`;
  $('foot').hidden = !review.items.some((item) => item.proposal);
  if (review.items.length === 0) {
    items.append(el('p', 'empty', 'No tool errors, corrections or permission stops. Nice day.'));
  }
  for (const item of review.items) items.append(card(item));
}

function card(item) {
  const kept = item.mark === 'kept' || item.mark === 'adjusted';
  const node = el('article', `item${item.mark ? ' settled' : ''}`);
  const label = el('p', 'label');
  label.append(el('span', 'n', item.id), LABEL[item.kind] ?? item.kind);
  if (item.count > 1) label.append(` · ${item.count} times`);
  node.append(label, rich(el('p', 'wrong'), item.wrong));
  if (item.prompt) {
    const prompt = el('p', 'prompt');
    prompt.append(el('b', '', 'The prompt: '));
    rich(prompt, `“${item.prompt}”`);
    node.append(prompt);
  }
  const text = kept ? item.kept : item.proposal?.text;
  const isTest = item.proposal?.kind === 'test';
  if (!text) {
    node.append(
      el(
        'p',
        'proposal none',
        review.asked
          ? 'Nothing to change for this one.'
          : 'No proposal: Claude Code could not be reached when this review ran.',
      ),
    );
  } else {
    const box = el('div', 'proposal');
    box.append(el('span', 'kind', isTest ? 'Proposed test' : 'Proposed CLAUDE.md line'));
    rich(box, text);
    node.append(box);
  }
  const row = el('div', 'row');
  const error = el('p', 'error');
  error.hidden = true;
  const act = async (action, value, buttons) => {
    for (const b of buttons) b.disabled = true;
    try {
      const res = await fetch(`${base}/review/mark`, {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify({ date: review.date, id: item.id, action, text: value }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || String(res.status));
      Object.assign(item, body.item);
      node.replaceWith(card(item));
    } catch (failure) {
      error.textContent =
        failure.message === 'Failed to fetch'
          ? 'The session has ended. Run `loop` again.'
          : failure.message;
      error.hidden = false;
      for (const b of buttons) b.disabled = false;
    }
  };
  if (kept) {
    row.append(
      el('span', 'state', isTest ? 'Kept: sent to Claude to write' : 'Kept: in CLAUDE.md'),
    );
    const undo = el('button', '', 'Undo');
    undo.type = 'button';
    undo.addEventListener('click', () => act('undo', undefined, [undo]));
    row.append(undo);
  } else if (text) {
    const keep = el('button', 'keep', 'Keep');
    const adjust = el('button', '', 'Adjust');
    const undo = el('button', '', 'Undo');
    for (const b of [keep, adjust, undo]) b.type = 'button';
    keep.addEventListener('click', () => act('keep', undefined, [keep, adjust, undo]));
    adjust.addEventListener('click', () => {
      const area = el('textarea');
      area.value = text;
      area.setAttribute('aria-label', 'Your version');
      node
        .querySelector('.proposal')
        .replaceChildren(
          el('span', 'kind', isTest ? 'Your version of the test' : 'Your version of the line'),
          area,
        );
      const save = el('button', 'keep', 'Keep this');
      save.type = 'button';
      save.addEventListener('click', () => act('adjust', area.value, [save, undo]));
      adjust.replaceWith(save);
      keep.remove();
      area.focus();
    });
    undo.addEventListener('click', () => act('undo', undefined, [keep, adjust, undo]));
    // A dropped one can still be kept, if the person changes their mind.
    if (item.mark === 'undone') row.append(el('span', 'state off', 'Dropped'), keep, adjust);
    else row.append(keep, adjust, undo);
  }
  row.append(error);
  if (row.childElementCount > 1) node.append(row);
  return node;
}

load();
