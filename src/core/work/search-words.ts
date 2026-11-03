/** The kinds of work (`WorkKind` in render.ts, which the window can't import: it reads files). */
type WorkKind = 'page' | 'slides' | 'doc' | 'sheet' | 'image' | 'pdf';

/**
 * The words a work search matches on (ADR-084), with no file access, so the window and the
 * service search the same way: what each kind is also called, how a query is split and folded,
 * the words around a match, and what counts as new since the last meeting.
 */

/** What each kind is also called, so "powerpoint" finds decks and "logo" finds images. */
export const KIND_WORDS: Record<WorkKind, string> = {
  page: 'page pages website site web',
  slides: 'slides slide deck decks presentation powerpoint keynote',
  doc: 'document documents doc docs writeup write-up brief plan',
  sheet: 'sheet sheets spreadsheet spreadsheets table csv excel numbers',
  image: 'image images picture pictures logo photo graphic',
  pdf: 'pdf pdfs',
};

/** Lower case, accents and curly quotes folded, so "Café" finds "cafe". */
export const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'");

/** The query's words, folded; at most eight, each up to 40 characters. */
export function queryWords(query: string | undefined): string[] {
  return fold(query ?? '')
    .split(/\s+/)
    .map((w) => w.replace(/^["'(]+|["'),.?!:;]+$/g, '').slice(0, 40))
    .filter(Boolean)
    .slice(0, 8);
}

/** Words around where `word` first appears in `text`, about 140 characters. */
export function snippetOf(text: string, word: string, width = 140): string | undefined {
  const at = fold(text).indexOf(word);
  if (at < 0) return undefined;
  const start = Math.max(0, at - Math.floor(width / 3));
  const end = Math.min(text.length, start + width);
  let s = text.slice(start, end).trim();
  // Whole words at the edges.
  if (start > 0) s = `…${s.replace(/^\S*\s/, '')}`;
  if (end < text.length) s = `${s.replace(/\s\S*$/, '')}…`;
  return s;
}

/** Changed after the loop's last meeting, or no meeting yet. */
export const isNewSince = (updatedAt: string, lastMeeting: string | undefined) =>
  !lastMeeting || updatedAt > lastMeeting;

/**
 * How well a piece matches: 0 is no match. Every word must match the title, the kind's words,
 * the loop's name or the text inside; title matches count most.
 */
export function scoreMatch(
  words: string[],
  fields: { title: string; kind: WorkKind; loop: string; text: () => string },
): { score: number; snippet?: string } {
  if (!words.length) return { score: 1 };
  const title = fold(fields.title);
  const kind = KIND_WORDS[fields.kind];
  const loop = fold(fields.loop);
  let score = 0;
  let snippet: string | undefined;
  let text: string | undefined;
  for (const w of words) {
    if (title.includes(w)) score += title.startsWith(w) || title.includes(` ${w}`) ? 6 : 4;
    else if (kind.split(' ').some((k) => k.startsWith(w))) score += 3;
    else if (loop.includes(w)) score += 2;
    else {
      text ??= fields.text();
      const s = snippetOf(text, w);
      if (!s) return { score: 0 };
      snippet ??= s;
      score += 1;
    }
  }
  return { score, ...(snippet && { snippet }) };
}
