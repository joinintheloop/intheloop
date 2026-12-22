import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { type FileHandle, lstat, open, realpath } from 'node:fs/promises';
import { extname, relative } from 'node:path';
import { createInflateRaw, constants as zlibConstants } from 'node:zlib';
import { SHARED_NEVER_READ } from '../guards/paths.js';
import { hidePrivate, redactSecrets } from './redact.js';
import { linkFree, type ReadRoot, within } from './scan.js';

/**
 * The words in one file of a folder the person picked (ADR-146), for the first draft of a loop.
 * The same rules as past work's reader (ADR-064, scan.ts): inside the folder, never through a
 * link, capped, and secrets hidden before anything is cut. What's new is the kinds of file: text
 * and code, web pages, Word, PowerPoint, Excel and OpenDocument files (their words, read from the
 * zip by the small reader here), and PDFs, RTF and old Word files through macOS's own tools.
 *
 * Nothing here writes, and nothing in a file is run: no macros, no scripts, no links followed.
 * Everything is asynchronous with a time limit, because the folder can be on a slow or sleeping
 * disk and the service also runs meetings.
 */

export type FileKind = 'document' | 'slides' | 'sheet' | 'page' | 'code' | 'picture' | 'other';

const KINDS: Record<Exclude<FileKind, 'other'>, string> = {
  document: 'md markdown txt text rtf rtfd doc docx odt pdf pages tex org',
  slides: 'ppt pptx odp key',
  sheet: 'csv tsv xls xlsx ods numbers',
  page: 'html htm',
  code: 'js mjs cjs ts tsx jsx py rb go rs java kt swift c h cc cpp hpp cs php vue svelte css scss sql sh ipynb json yml yaml toml xml',
  picture: 'png jpg jpeg gif webp heic heif tif tiff bmp svg psd ai sketch fig raw dng',
};
const KIND_OF = new Map(
  Object.entries(KINDS).flatMap(([k, list]) => list.split(' ').map((e) => [e, k as FileKind])),
);
const ext = (path: string) => extname(path).slice(1).toLowerCase();

export const kindOf = (path: string): FileKind => KIND_OF.get(ext(path)) ?? 'other';

const OFFICE = new Set(['docx', 'pptx', 'xlsx', 'odt', 'odp', 'ods']);
const MAC_TOOLS = new Set(['pdf', 'rtf', 'doc']);
/** Data and settings, or formats only their own app reads: names only. */
const NAMES_ONLY = new Set(
  'json yml yaml toml xml ipynb pages numbers key xls ppt rtfd'.split(' '),
);
const TEXT = new Set(
  [KINDS.document, KINDS.sheet, KINDS.page, KINDS.code]
    .join(' ')
    .split(' ')
    .filter((e) => !OFFICE.has(e) && !MAC_TOOLS.has(e) && !NAMES_ONLY.has(e)),
);

/** Whether this reader can get words out of a file with this name. */
export const canRead = (path: string): boolean =>
  TEXT.has(ext(path)) || OFFICE.has(ext(path)) || MAC_TOOLS.has(ext(path));

/** Files bigger than this aren't opened (text is read from its start, whatever its size). */
export const FILE_BYTES = 30 * 1024 * 1024;

/** Gives up after "ms", or when the person cancels; the work underneath may end later, unused. */
export function withTime<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const done = (then: () => void) => {
      clearTimeout(t);
      signal?.removeEventListener('abort', stop);
      then();
    };
    const stop = () => done(() => reject(new Error('cancelled')));
    const t = setTimeout(() => done(() => reject(new Error('too slow'))), ms);
    signal?.addEventListener('abort', stop, { once: true });
    p.then(
      (v) => done(() => resolve(v)),
      (e) => done(() => reject(e)),
    );
    if (signal?.aborted) stop();
  });
}

/**
 * A file iCloud, Dropbox or Drive keeps online and hasn't downloaded: it has a size and nothing
 * on the disk. Opening one waits for the whole download, so it's left alone and counted.
 */
export const cloudOnly = (st: { size: number; blocks: number }): boolean =>
  st.size > 0 && st.blocks === 0;

/** Names that say passwords or keys. */
const PRIVATE_NAME =
  /(^|[^a-z])(pass(word|code|wd|phrase)s?|credentials?|secrets?|recovery[ _-]?(codes?|keys?)|backup[ _-]?codes?|seed[ _-]?phrases?|private[ _-]?keys?|api[ _-]?keys?|1password|lastpass|bitwarden)([^a-z]|$)/i;

/** Never opened, and never named to Claude. "rel" is inside the folder, with "/" between parts. */
export const offLimits = (rel: string): boolean =>
  PRIVATE_NAME.test(rel) || SHARED_NEVER_READ.some((re) => re.test(rel));

/** `left`: it holds or may hold passwords or keys, so all of it was left alone. */
export type FileText =
  | { text: string; hidden: number; chars: number }
  | { skipped: string; left?: true };

/** Which file on the disk a path was when the folder was looked through. */
export interface FileId {
  dev: number;
  ino: number;
}
const same = (a: FileId, b: FileId) => a.dev === b.dev && a.ino === b.ino;

/** The words at the start of a file, at most "max" characters, secrets hidden; or why not. */
export async function readFileText(
  file: string,
  max: number,
  root: ReadRoot,
  o: { signal?: AbortSignal; ms?: number; seen?: FileId } = {},
): Promise<FileText> {
  try {
    return await withTime(read(file, max, root, o.signal, o.seen), o.ms ?? 10_000, o.signal);
  } catch (e) {
    if (o.signal?.aborted) throw e;
    if (e instanceof PasswordList) return { skipped: e.message, left: true };
    const { code, message } = e as NodeJS.ErrnoException;
    if (code === 'EPERM' || code === 'EACCES') return { skipped: 'macOS didn’t allow it' };
    if (code === 'ENOENT') return { skipped: 'not there' };
    if (code === 'ELOOP') return { skipped: 'a link to somewhere else' };
    return { skipped: message === 'too slow' ? 'took too long to open' : 'couldn’t be read' };
  }
}

async function read(
  file: string,
  max: number,
  root: ReadRoot,
  signal?: AbortSignal,
  seen?: FileId,
): Promise<FileText> {
  const st = await lstat(file);
  if (st.isSymbolicLink()) return { skipped: 'a link to somewhere else' };
  if (!st.isFile()) return { skipped: 'not a file' };
  if (seen && !same(st, seen)) return { skipped: CHANGED };
  if (cloudOnly(st)) return { skipped: 'only in the cloud' };
  const e = ext(file);
  if (!TEXT.has(e) && st.size > FILE_BYTES) return { skipped: 'too big' };
  const real = await realpath(file);
  const realRoot = await realpath(root.dir);
  if (!within(file, root.dir) || !linkFree(root) || !within(real, realRoot))
    return { skipped: 'outside the folder you picked' };
  // The rules are for the file that's opened, whatever the path that led to it was called.
  const rel = relative(realRoot, real);
  if (offLimits(rel) || /(^|\/)\./.test(rel))
    return { skipped: 'may hold passwords or keys', left: true };

  // More than the cap, so secrets are hidden in whole lines before the cut (as scan.ts does).
  const room = max * 4 + 2048;
  let raw: string;
  // Not waiting: a pipe put in the file's place would otherwise hold the open for ever.
  const fd = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    // Swapped between the checks above and here: what's open must be the file they were about.
    // Everything after this reads from the open file, never from the path again.
    const now = await fd.stat();
    if (!now.isFile() || !same(now, st)) return { skipped: CHANGED };
    if (!TEXT.has(e) && now.size > FILE_BYTES) return { skipped: 'too big' };
    if (MAC_TOOLS.has(e)) raw = await macText(await bytes(fd, 0, now.size), e, signal);
    else if (OFFICE.has(e)) raw = await officeText(fd, now.size, e);
    else raw = await plainText(fd, e, room);
  } finally {
    await fd.close();
  }
  if (raw.includes('\0')) return { skipped: 'not text' };
  if (hasPasswordColumn(raw, file)) throw new PasswordList();
  if (raw.length > room) {
    const line = raw.lastIndexOf('\n', room);
    raw = raw.slice(0, line > max ? line : room);
  }
  const r = redactSecrets(raw);
  const text = hidePrivate(r.text)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n')
    .trim()
    .slice(0, max);
  if (!text) return { skipped: 'no words in it' };
  return { text, hidden: r.hidden, chars: text.length };
}

const CHANGED = 'changed since the folder was looked at';

/** A table with a heading that names passwords holds them in every row under it. */
class PasswordList extends Error {
  constructor() {
    super('looks like a list of passwords');
  }
}
const PASSWORDS =
  /pass[ _-]?(word|code|phrase)|(?<![a-z])(passwd|pwd|pin|cvv2?|cvc2?)(?![a-z])|seed[ _-]?(phrase|words)|(recovery|backup)[ _-]?(code|key|phrase)/i;
const wordsIn = (s: string) => s.split(/\s+/).filter(Boolean).length;
/** Short enough to be a heading or a label, not a sentence about passwords. */
const heading = (cell: string) => PASSWORDS.test(cell) && wordsIn(cell) <= 6;
const cellsOf = (line: string) => line.split(/[,;\t|]/);

/**
 * Whether a sheet, or a table in a document, has a heading like that anywhere in what was read:
 * a title or notes often come first, and one sheet can hold several tables. It leaves out a file
 * that only mentions a password in a cell, which costs a draft little.
 */
function hasPasswordColumn(raw: string, file: string): boolean {
  const kind = kindOf(file);
  const lines = raw.split(/[\r\n]+/);
  if (kind === 'sheet') return lines.some((l) => cellsOf(l).some(heading));
  if (kind !== 'document' && kind !== 'slides') return false;
  // macOS gives a table's cells a line each, and a PDF's as one line of words.
  if (MAC_TOOLS.has(ext(file)))
    return lines.some(
      (l) =>
        PASSWORDS.test(l) &&
        (wordsIn(l) <= 3 ||
          (wordsIn(l) <= 10 &&
            /\b(user ?(name|id)?|log-?ins?|e-?mail|site|website|account|service|url|app)\b/i.test(
              l,
            ))),
    );
  return lines.some((l) => /[\t|]/.test(l.trim()) && l.trim().split(/[\t|]/).some(heading));
}

/** The same for tables written as XML or HTML, whose cells are gone once the tags are. */
function checkTables(xml: string): void {
  const cells = xml.split(/<(?:w:tc|a:tc|table:table-cell|td|th)(?=[\s>])/i).slice(1);
  for (const c of cells) {
    const inside = c
      .slice(c.indexOf('>') + 1)
      .split(/<\/(?:w:tc|a:tc|table:table-cell|td|th)>/i)[0]!;
    if (heading(words(inside.replace(/<br\b[^>]*>/gi, ' ')))) throw new PasswordList();
  }
}

async function plainText(fd: FileHandle, e: string, room: number): Promise<string> {
  // A page's words can start after a long head of styles.
  const page = e === 'html' || e === 'htm';
  const buf = Buffer.alloc(page ? Math.max(room, 128 * 1024) : room);
  const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
  const b = buf.subarray(0, bytesRead);
  const utf16 = b[0] === 0xff && b[1] === 0xfe;
  let text = utf16 ? b.subarray(2).toString('utf16le') : b.toString('utf8');
  text = text.replace(/^\u{feff}/u, '');
  // End on a whole line when there is one: half a key wouldn't be recognised as one.
  if (bytesRead === buf.length && text.includes('\n')) text = text.slice(0, text.lastIndexOf('\n'));
  if (!page) return text;
  checkTables(text);
  return unescapeXml(
    text
      .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
      .replace(/<(script|style|svg|noscript|template)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
      .replace(/<\/?(?:p|div|h[1-6]|li|tr|section|header|footer|br|title)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  );
}

const unescapeXml = (t: string) =>
  t
    .replace(/&#(x?)([0-9a-f]{1,6});/gi, (_, x: string, n: string) => {
      const c = Number.parseInt(n, x ? 16 : 10);
      return c > 31 && c < 0x110000 ? String.fromCodePoint(c) : ' ';
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

// ── Word, PowerPoint, Excel and OpenDocument: words from the zip ────────────────────────────

interface ZipEntry {
  name: string;
  method: number;
  size: number;
  at: number;
}

/** The most unpacked from one part of a file, however small it was packed (a zip bomb stops here). */
const PART_BYTES = 2 * 1024 * 1024;

async function bytes(fd: FileHandle, at: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fd.read(buf, 0, length, at);
  return buf.subarray(0, bytesRead);
}

async function zipEntries(fd: FileHandle, size: number): Promise<Map<string, ZipEntry>> {
  const span = Math.min(size, 65_557);
  const tail = await bytes(fd, size - span, span);
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > tail.length) throw new Error('not a zip');
  const length = Math.min(tail.readUInt32LE(end + 12), PART_BYTES);
  const dir = await bytes(fd, tail.readUInt32LE(end + 16), length);
  const out = new Map<string, ZipEntry>();
  for (let i = 0; i + 46 <= dir.length && dir.readUInt32LE(i) === 0x02014b50; ) {
    const nameLength = dir.readUInt16LE(i + 28);
    const name = dir.toString('utf8', i + 46, i + 46 + nameLength);
    out.set(name, {
      name,
      method: dir.readUInt16LE(i + 10),
      size: dir.readUInt32LE(i + 20),
      at: dir.readUInt32LE(i + 42),
    });
    i += 46 + nameLength + dir.readUInt16LE(i + 30) + dir.readUInt16LE(i + 32);
  }
  return out;
}

async function part(fd: FileHandle, e: ZipEntry | undefined): Promise<string> {
  if (!e || (e.method !== 0 && e.method !== 8)) return '';
  const head = await bytes(fd, e.at, 30);
  if (head.length < 30 || head.readUInt32LE(0) !== 0x04034b50) return '';
  const from = e.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  const packed = await bytes(fd, from, Math.min(e.size, PART_BYTES));
  return (e.method === 0 ? packed : await inflate(packed)).toString('utf8');
}

/** Unpacks up to PART_BYTES; a part cut short gives what came before the cut. */
function inflate(packed: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const z = createInflateRaw({ finishFlush: zlibConstants.Z_SYNC_FLUSH });
    const out: Buffer[] = [];
    let n = 0;
    const finish = () => resolve(Buffer.concat(out).subarray(0, PART_BYTES));
    z.on('data', (c: Buffer) => {
      out.push(c);
      n += c.length;
      if (n >= PART_BYTES) {
        finish();
        z.destroy();
      }
    });
    z.on('end', finish);
    z.on('error', reject);
    z.end(packed);
  });
}

/** The words in a part: text runs joined, a new line for each paragraph. */
const words = (xml: string) =>
  unescapeXml(
    xml
      .replace(/<(?:w:tab|text:tab)\b[^>]*>/g, '\t')
      .replace(/<(?:w:br|a:br|text:line-break|text:s)\b[^>]*>/g, ' ')
      .replace(/<\/(?:w:p|a:p|text:p|text:h|table:table-row)>/g, '\n')
      .replace(/<\/table:table-cell>/g, ' ')
      .replace(/<[^>]*>/g, ''),
  );

const MAX_SLIDES = 15;
const MAX_ROWS = 40;
const MAX_CELLS = 12;

async function officeText(fd: FileHandle, size: number, e: string): Promise<string> {
  const zip = await zipEntries(fd, size);
  if (e === 'docx') {
    const body = await part(fd, zip.get('word/document.xml'));
    checkTables(body);
    return words(body.slice(Math.max(0, body.indexOf('<w:body'))));
  }
  if (e === 'pptx') {
    const slides = [...zip.values()]
      .flatMap((x) => {
        const n = /^ppt\/slides\/slide(\d+)\.xml$/.exec(x.name)?.[1];
        return n ? [{ n: Number(n), x }] : [];
      })
      .sort((a, b) => a.n - b.n)
      .slice(0, MAX_SLIDES);
    const out: string[] = [];
    for (const { n, x } of slides) {
      const xml = await part(fd, x);
      checkTables(xml);
      const said = words(xml).trim();
      if (said) out.push('Slide ' + n + ':', said);
    }
    return out.join('\n');
  }
  if (e === 'xlsx') return excelText(fd, zip);
  const body = await part(fd, zip.get('content.xml'));
  checkTables(body);
  return words(body.slice(Math.max(0, body.indexOf('<office:body'))));
}

/** The first rows of a workbook's first two sheets, as they'd read across. */
async function excelText(fd: FileHandle, zip: Map<string, ZipEntry>): Promise<string> {
  const shared = (await part(fd, zip.get('xl/sharedStrings.xml')))
    .split(/<si(?:\s[^>]*)?>/)
    .slice(1)
    .map((s) => words(s.split('</si>')[0]!).trim());
  const out: string[] = [];
  for (const n of [1, 2]) {
    const xml = await part(fd, zip.get('xl/worksheets/sheet' + n + '.xml'));
    for (const row of xml.split('<row').slice(1, MAX_ROWS + 1)) {
      const cells = row
        .split('<c ')
        .slice(1, MAX_CELLS + 1)
        .map((c) => {
          const attrs = c.slice(0, c.indexOf('>'));
          const v = /<v>([^<]*)<\/v>/.exec(c)?.[1];
          if (/\bt="s"/.test(attrs)) return shared[Number(v)] ?? '';
          if (/\bt="inlineStr"/.test(attrs)) return words(c.slice(c.indexOf('>') + 1));
          return unescapeXml(v ?? '');
        })
        .map((c) => c.trim());
      if (cells.some(Boolean)) out.push(cells.join(', '));
    }
  }
  return out.join('\n');
}

// ── PDFs, RTF and old Word files: macOS reads them, in a process of its own ─────────────────

/** The words of a PDF's first pages, from PDFKit. The file comes in on stdin. */
const PDF_WORDS = [
  "ObjC.import('PDFKit');",
  'function run() {',
  '  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;',
  '  const d = $.PDFDocument.alloc.initWithData(data);',
  '  const out = [];',
  '  const n = Math.min(Number(d.pageCount) || 0, 5);',
  "  for (let i = 0; i < n; i++) out.push(ObjC.unwrap(d.pageAtIndex(i).string) || '');",
  '  return out.join(String.fromCharCode(10));',
  '}',
].join('\n');

/** Given the bytes of the file that was checked, never its path, which could change meanwhile. */
function macText(data: Buffer, e: string, signal?: AbortSignal): Promise<string> {
  if (process.platform !== 'darwin') return Promise.resolve('');
  const [cmd, args] =
    e === 'pdf'
      ? ['/usr/bin/osascript', ['-l', 'JavaScript', '-e', PDF_WORDS]]
      : ['/usr/bin/textutil', ['-convert', 'txt', '-stdout', '-stdin', '-format', e]];
  return new Promise((resolve, reject) => {
    const child = execFile(
      cmd as string,
      args as string[],
      {
        timeout: 9_000,
        killSignal: 'SIGKILL',
        maxBuffer: PART_BYTES,
        // Only what these tools need: never a key of ours.
        env: { HOME: process.env.HOME, LANG: 'en_US.UTF-8' },
        ...(signal && { signal }),
      },
      (err, stdout) => {
        // More words than fit is fine: what came first is what's read.
        if (err && (err as { code?: unknown }).code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          reject(new Error('couldn’t be read'));
        else resolve(stdout);
      },
    );
    // It can stop before it has read everything; how it ended is said above.
    child.stdin?.on('error', () => {});
    child.stdin?.end(data);
  });
}
