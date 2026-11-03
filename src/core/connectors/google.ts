import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { marked } from 'marked';
import { kindOf, portableCsv, splitSlides } from '../work/render.js';
import type { Connectors } from './session.js';

/**
 * Sends a piece of work to Google through the person's own Google connectors (ADR-022): a
 * document becomes a Google Doc, a sheet a Google Sheet, a deck Google Slides. The file in
 * `site/` stays the source of truth; each export makes a fresh Google copy and remembers the
 * latest, because the Drive connector can't replace a file's content in place.
 */

const DRIVE = 'mcp__claude_ai_Google_Drive__';
const SLIDES = 'mcp__claude_ai_Google_Slides__';

export const GOOGLE_TOOLS = {
  createFile: `${DRIVE}create_file`,
  readPresentation: `${SLIDES}read_presentation`,
  updatePresentation: `${SLIDES}update_presentation`,
} as const;

export type GoogleKind = 'doc' | 'sheet' | 'slides';

export const GOOGLE_APP: Record<GoogleKind, string> = {
  doc: 'Google Docs',
  sheet: 'Google Sheets',
  slides: 'Google Slides',
};

export interface ExportRecord {
  path: string;
  kind: GoogleKind;
  fileId: string;
  url: string;
  title: string;
  exportedAt: string;
}

export const EXPORTS_FILE = '.inloop/exports.json';

export function googleKind(path: string): GoogleKind | undefined {
  const k = kindOf(path);
  return k === 'doc' || k === 'sheet' || k === 'slides' ? k : undefined;
}

/** Which Google tools a kind needs, so the app can say what to connect before trying. */
export function toolsFor(kind: GoogleKind): string[] {
  return kind === 'slides'
    ? [GOOGLE_TOOLS.createFile, GOOGLE_TOOLS.readPresentation, GOOGLE_TOOLS.updatePresentation]
    : [GOOGLE_TOOLS.createFile];
}

const titleFor = (path: string, source: string) =>
  /^#\s+(.+)$/m.exec(source)?.[1]?.trim() ?? basename(path).replace(/\.(slides\.)?md$|\.csv$/i, '');

export async function exportToGoogle(
  c: Connectors,
  projectDir: string,
  path: string,
  now = new Date(),
): Promise<ExportRecord> {
  const kind = googleKind(path);
  if (!kind) throw new Error('Only documents, sheets and slide decks go to Google.');
  const source = readFileSync(join(projectDir, 'site', path), 'utf8');
  const title = titleFor(path, source);

  let file: { id: string; url: string };
  if (kind === 'doc') {
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>${marked.parse(source, { async: false })}</body></html>`;
    file = created(
      await c.call(GOOGLE_TOOLS.createFile, {
        title,
        textContent: html,
        contentMimeType: 'text/html',
      }),
    );
  } else if (kind === 'sheet') {
    file = created(
      await c.call(GOOGLE_TOOLS.createFile, {
        title,
        // Formulas that read a sibling sheet are sent as their values (ADR-058).
        textContent: portableCsv(join(projectDir, 'site', path), source),
        contentMimeType: 'text/csv',
      }),
    );
  } else {
    file = created(
      await c.call(GOOGLE_TOOLS.createFile, {
        title,
        contentMimeType: 'application/vnd.google-apps.presentation',
      }),
    );
    await fillPresentation(c, file.id, source);
  }

  const record: ExportRecord = {
    path,
    kind,
    fileId: file.id,
    url: file.url,
    title,
    exportedAt: now.toISOString(),
  };
  saveExport(projectDir, record);
  return record;
}

function created(r: unknown): { id: string; url: string } {
  const o = (r ?? {}) as { id?: unknown; viewUrl?: unknown };
  if (typeof o.id !== 'string' || !o.id) throw new Error('Google didn’t return the new file.');
  const url =
    typeof o.viewUrl === 'string' && /^https:\/\/(docs|drive)\.google\.com\//.test(o.viewUrl)
      ? o.viewUrl
      : `https://drive.google.com/open?id=${encodeURIComponent(o.id)}`;
  return { id: o.id, url };
}

// ── slides ──────────────────────────────────────────────────────────────────────────────────

export interface SlideText {
  title: string;
  body: string;
  /** [start, end) ranges of `body` that are bullet points. */
  bullets: [number, number][];
  notes: string;
}

/** Strips Markdown to what a Slides text box holds: plain lines, with bullets marked. */
export function slideText(md: string, notes = ''): SlideText {
  let title = '';
  const lines: { text: string; bullet: boolean }[] = [];
  for (const raw of md.split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim() || /^\s*\|?\s*:?-{3,}/.test(line)) continue;
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h && !title) {
      title = inline(h[1] ?? '');
      continue;
    }
    const li = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      lines.push({ text: inline(li[1] ?? ''), bullet: true });
      continue;
    }
    if (/^\s*!\[/.test(line)) continue;
    const row = /^\s*\|(.*)\|\s*$/.exec(line);
    const text = row
      ? (row[1] ?? '')
          .split('|')
          .map((c) => inline(c.trim()))
          .join('   ')
      : inline(h ? (h[1] ?? '') : line.replace(/^>\s?/, ''));
    lines.push({ text, bullet: false });
  }
  let body = '';
  const bullets: [number, number][] = [];
  lines.forEach((l, i) => {
    const start = body.length;
    body += l.text + (i < lines.length - 1 ? '\n' : '');
    if (l.bullet) bullets.push([start, start + l.text.length + (i < lines.length - 1 ? 1 : 0)]);
  });
  return { title, body, bullets, notes: notes.trim() };
}

/**
 * Markdown inline text as plain text, through marked itself so code spans and intraword
 * underscores (`customer_id`) survive. Characters Slides' insertText strips (control
 * characters, the private use area) go first, so bullet ranges count what Google keeps.
 */
function inline(s: string): string {
  const html = marked.parseInline(s, { async: false }) as string;
  return html
    .replace(/<img[^>]*>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(GOOGLE_STRIPS, '')
    .trim();
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what Google strips
const GOOGLE_STRIPS = /[\u0000-\u0008\u000b-\u001f\ue000-\uf8ff]/g;

const sid = (i: number, part: string) => `inloop_s${i}_${part}`;

/** The Slides requests that build a deck: a title slide, then title-and-body slides. */
export function slideRequests(slides: SlideText[]): Record<string, unknown>[] {
  const reqs: Record<string, unknown>[] = [];
  slides.forEach((s, i) => {
    const first = i === 0;
    reqs.push({
      createSlide: {
        objectId: sid(i, 'p'),
        insertionIndex: i,
        slideLayoutReference: { predefinedLayout: first ? 'TITLE' : 'TITLE_AND_BODY' },
        placeholderIdMappings: [
          {
            layoutPlaceholder: { type: first ? 'CENTERED_TITLE' : 'TITLE', index: 0 },
            objectId: sid(i, 't'),
          },
          {
            layoutPlaceholder: { type: first ? 'SUBTITLE' : 'BODY', index: 0 },
            objectId: sid(i, 'b'),
          },
        ],
      },
    });
    if (s.title) reqs.push({ insertText: { objectId: sid(i, 't'), text: s.title } });
    if (s.body) {
      reqs.push({ insertText: { objectId: sid(i, 'b'), text: s.body } });
      for (const [startIndex, endIndex] of s.bullets) {
        reqs.push({
          createParagraphBullets: {
            objectId: sid(i, 'b'),
            textRange: { type: 'FIXED_RANGE', startIndex, endIndex },
          },
        });
      }
    }
  });
  return reqs;
}

async function fillPresentation(c: Connectors, id: string, source: string): Promise<void> {
  const slides = splitSlides(source).map((s) => slideText(s.body, s.notes));
  if (!slides.length) return;
  const before = slideIds(
    await c.call(GOOGLE_TOOLS.readPresentation, {
      presentationId: id,
      fields: ['slides.objectId'],
    }),
  );
  await c.call(GOOGLE_TOOLS.updatePresentation, {
    presentationId: id,
    requests: [
      ...slideRequests(slides),
      // A new presentation starts with one empty slide of its own.
      ...before.map((objectId) => ({ deleteObject: { objectId } })),
    ],
  });
  if (!slides.some((s) => s.notes)) return;
  const read = unwrap(
    await c.call(GOOGLE_TOOLS.readPresentation, {
      presentationId: id,
      fields: ['slides(objectId,slideProperties.notesPage.notesProperties.speakerNotesObjectId)'],
    }),
  ) as { slides?: NotesSlide[] };
  const notesFor = new Map(
    (read.slides ?? []).map((s) => [
      s.objectId,
      s.slideProperties?.notesPage?.notesProperties?.speakerNotesObjectId,
    ]),
  );
  const requests = slides.flatMap((s, i) => {
    const target = notesFor.get(sid(i, 'p'));
    return s.notes && target ? [{ insertText: { objectId: target, text: s.notes } }] : [];
  });
  if (requests.length)
    await c.call(GOOGLE_TOOLS.updatePresentation, { presentationId: id, requests });
}

interface NotesSlide {
  objectId?: string;
  slideProperties?: { notesPage?: { notesProperties?: { speakerNotesObjectId?: string } } };
}

/** The Slides connector wraps a presentation in `content`; Drive's results aren't wrapped. */
export function unwrap(r: unknown): Record<string, unknown> {
  const o = (r ?? {}) as Record<string, unknown>;
  return o.content && typeof o.content === 'object' && !Array.isArray(o.content)
    ? (o.content as Record<string, unknown>)
    : o;
}

function slideIds(r: unknown): string[] {
  const slides = (unwrap(r) as { slides?: { objectId?: unknown }[] }).slides ?? [];
  return slides.map((s) => s.objectId).filter((x): x is string => typeof x === 'string');
}

// ── the export log ──────────────────────────────────────────────────────────────────────────

export function listExports(projectDir: string): ExportRecord[] {
  const p = join(projectDir, EXPORTS_FILE);
  if (!existsSync(p)) return [];
  try {
    const list = JSON.parse(readFileSync(p, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** The latest export of each piece of work. */
export function latestExports(projectDir: string): Record<string, ExportRecord> {
  const out: Record<string, ExportRecord> = {};
  for (const r of listExports(projectDir)) out[r.path] = r;
  return out;
}

function saveExport(projectDir: string, record: ExportRecord): void {
  const p = join(projectDir, EXPORTS_FILE);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify([...listExports(projectDir), record], null, 2)}\n`);
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
