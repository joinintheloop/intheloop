import type { Draft, Recovery } from '../../shared/ipc.js';

/** The one quiet line after a recovery reload: what happened, and that drafts were kept. */
export function recoveryNotice(r: Recovery): string {
  const what =
    r.reason === 'service'
      ? r.meeting
        ? 'The background service restarted, which ended the meeting. Join again when you’re ready.'
        : 'The background service stopped for a moment and is running again.'
      : r.meeting
        ? 'The window reloaded after a problem, which ended the meeting. Join again when you’re ready.'
        : 'The window reloaded after a problem.';
  return r.drafts.length ? `${what} Anything you’d typed is kept.` : what;
}

/**
 * Unsent text survives the window reloading to recover (a lost background service, or WebKit's
 * page process crashing). Every couple of seconds the window hands the shell what's typed in its
 * text fields; after a recovery reload the shell hands it back, and each draft goes back into the
 * same field on the same screen when it next appears, so a half-written note returns when its
 * sheet is opened again. Generic on purpose: no screen has to opt in.
 *
 * A draft's key is the field's name plus where it sits (the screen's title and the nearest
 * heading around the field), so project A's note never lands in project B's identical field.
 * A field that's still loading (disabled, or its value still changing) is waited for, so a
 * draft isn't placed and then overwritten by the field's saved contents.
 */

const FIELDS =
  'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"]';
/** Long enough for About me; anything longer isn't a draft. */
const MAX_DRAFT = 20_000;
/** A draft that hasn't found its field by then is dropped. */
export const RESTORE_FOR_MS = 10 * 60_000;
/** A field counts as loaded once it's enabled and its value has held this long. */
export const SETTLE_MS = 600;
const TICK_MS = 150;

type FieldLike = {
  tagName: string;
  type?: string;
  value: string;
  getAttribute(name: string): string | null;
  closest?(selector: string): unknown;
};

/** What a field is called, stably across a reload; null for fields with no name of their own. */
export function fieldName(el: FieldLike): string | null {
  if (el.type === 'password' || el.getAttribute('autocomplete') === 'off') return null;
  if (el.closest?.('[data-no-stash]')) return null;
  for (const attr of ['data-draft', 'id', 'name', 'aria-label', 'placeholder']) {
    const v = el.getAttribute(attr)?.trim();
    if (v) return `${el.tagName.toLowerCase()}:${v}`;
  }
  return null;
}

const text = (el: Element | null | undefined) =>
  (el?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);

/**
 * Where a field sits: the screen's title (the app's first `h1`, which names the project in a
 * meeting or the Work view) and the nearest heading around the field (a sheet's, a panel's).
 */
export function scopeOf(el: Element): string {
  const doc = el.ownerDocument;
  // In a sheet, the sheet is the place (and home's headline behind it can change meanwhile).
  const inSheet = el.closest('[aria-modal="true"], [role="dialog"], dialog');
  const title = inSheet ? '' : text(doc.querySelector('#root h1'));
  let near = '';
  for (let p = el.parentElement; p && p.id !== 'root'; p = p.parentElement) {
    const h = p.querySelector('h1, h2, h3');
    if (h) {
      near = text(h);
      break;
    }
  }
  return `${title}|${near}`;
}

/** Keys for a list of fields, numbering repeats so two same-named fields stay apart. */
export function draftKeys<F extends FieldLike>(
  fields: F[],
  scope: (f: F) => string = () => '',
): (string | null)[] {
  const seen = new Map<string, number>();
  return fields.map((f) => {
    const name = fieldName(f);
    if (!name) return null;
    const key = `${scope(f)}|${name}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n ? `${key}#${n}` : key;
  });
}

/** The typed, unsent text in these fields. */
export function draftsOf<F extends FieldLike>(
  fields: F[],
  scope: (f: F) => string = () => '',
): Draft[] {
  const keys = draftKeys(fields, scope);
  const out: Draft[] = [];
  fields.forEach((f, i) => {
    const key = keys[i];
    if (key && f.value.trim() && f.value.length <= MAX_DRAFT) out.push({ key, value: f.value });
  });
  return out;
}

type Field = HTMLInputElement | HTMLTextAreaElement;
const fieldsOf = (doc: Document) => [...doc.querySelectorAll<Field>(FIELDS)];

export function snapshotDrafts(doc: Document = document): Draft[] {
  return draftsOf(fieldsOf(doc), scopeOf);
}

/** Sets a React-controlled field's value the way typing would, so its state follows. */
function fill(el: Field, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Puts each draft back into its field once that field is on screen and has loaded. If the person
 * types there first, their typing wins and the draft is dropped. Stops by itself once every draft
 * is placed or after `RESTORE_FOR_MS`. `left()` is what hasn't been placed, so a second recovery
 * doesn't lose it.
 */
export function restoreDrafts(
  drafts: Draft[],
  doc: Document = document,
): { stop: () => void; left: () => Draft[] } {
  const left = new Map(drafts.map((d) => [d.key, d.value]));
  const remaining = () => [...left].map(([key, value]) => ({ key, value }));
  if (!left.size) return { stop: () => undefined, left: remaining };
  /** Fields waiting to settle: the value last seen, since when, and whether the person typed. */
  const watching = new WeakMap<Field, { value: string; since: number; typed: boolean }>();
  const tick = () => {
    const fields = fieldsOf(doc);
    draftKeys(fields, scopeOf).forEach((key, i) => {
      const el = fields[i]!;
      const draft = key ? left.get(key) : undefined;
      if (draft === undefined) return;
      let w = watching.get(el);
      if (!w) {
        w = { value: el.value, since: Date.now(), typed: false };
        const seen = w;
        el.addEventListener('input', (e) => {
          if (e.isTrusted) seen.typed = true;
        });
        watching.set(el, w);
      }
      if (w.typed) {
        left.delete(key!);
        return;
      }
      if (el.disabled || el.readOnly || el.value !== w.value) {
        w.value = el.value;
        w.since = Date.now();
        return;
      }
      if (Date.now() - w.since < SETTLE_MS) return;
      if (el.value !== draft) fill(el, draft);
      left.delete(key!);
    });
    if (!left.size) stop();
  };
  const interval = setInterval(tick, TICK_MS);
  const timer = setTimeout(() => {
    left.clear();
    stop();
  }, RESTORE_FOR_MS);
  const stop = () => {
    clearInterval(interval);
    clearTimeout(timer);
  };
  tick();
  return { stop, left: remaining };
}
