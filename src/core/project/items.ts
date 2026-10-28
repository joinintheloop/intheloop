/**
 * One line format for every tracked item in a project's markdown files (tasks, feedback,
 * questions):
 *
 *   - [ ] task_k3m9xq: Shorten the hero headline {fb=fb_abc123,fb_def456}
 *
 * The leading checkbox holds the status, the id comes first so it's easy to quote in a meeting,
 * and `{k=v …}` attributes at the end carry links. People can read and hand-edit these files; the
 * app parses them back losslessly. Lines that don't match are preserved verbatim.
 */

export const STATUS_MARKS = {
  ' ': 'todo',
  '~': 'doing',
  x: 'done',
  '?': 'blocked',
  '-': 'dropped',
} as const;
export type ItemStatus = (typeof STATUS_MARKS)[keyof typeof STATUS_MARKS];
const MARK_FOR = Object.fromEntries(Object.entries(STATUS_MARKS).map(([m, s]) => [s, m])) as Record<
  ItemStatus,
  string
>;

export interface Item {
  id: string;
  status: ItemStatus;
  text: string;
  attrs: Record<string, string>;
}

const LINE =
  /^- \[([ ~x?-])\] ([a-z]+_[0-9a-z]+): (.*?)(?:\s+\{((?:[^{}"]|"(?:[^"\\]|\\.)*")*)\})?\s*$/;
// k=v or k="quoted value with spaces"
const ATTR = /([\w.-]+)=(?:"((?:[^"\\]|\\.)*)"|(\S+))/g;

export function parseItem(line: string): Item | undefined {
  const m = line.match(LINE);
  if (!m) return undefined;
  const [, mark, id, text, rawAttrs] = m;
  const attrs: Record<string, string> = {};
  for (const a of (rawAttrs ?? '').matchAll(ATTR)) {
    attrs[a[1]!] = a[2] !== undefined ? a[2].replace(/\\(.)/g, '$1') : a[3]!;
  }
  return {
    id: id!,
    status: STATUS_MARKS[mark as keyof typeof STATUS_MARKS],
    text: text!.trim(),
    attrs,
  };
}

export function formatItem(item: Item): string {
  const attrs = Object.entries(item.attrs)
    .filter(([, v]) => v !== '')
    .map(([k, v]) => {
      const flat = v.replace(/\s+/g, ' ').replace(/[{}]/g, '');
      return /^[^\s"]+$/.test(flat) ? `${k}=${flat}` : `${k}="${flat.replace(/(["\\])/g, '\\$1')}"`;
    })
    .join(' ');
  const text = item.text.replace(/\s+/g, ' ').replace(/[{}]/g, '').trim();
  return `- [${MARK_FOR[item.status]}] ${item.id}: ${text}${attrs ? ` {${attrs}}` : ''}`;
}

export const splitList = (v: string | undefined) => (v ? v.split(',').filter(Boolean) : []);
