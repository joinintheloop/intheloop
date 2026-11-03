import { gunzipSync } from 'node:zlib';

/**
 * A small, strict reader for the gzipped tarballs GitHub serves (ADR-065). Written here rather
 * than taken from a package so every case is ours to refuse: it reads headers and bytes, never
 * touches the disk, and reports links, devices and anything odd as what they are, for the
 * extractor to drop. Limits are enforced while reading, so a zip bomb or a flood of tiny files
 * stops early.
 */

export type EntryType = 'file' | 'dir' | 'symlink' | 'hardlink' | 'other';

export interface TarEntry {
  /** The path as the archive gives it (pax or GNU long names applied). Not yet checked. */
  path: string;
  type: EntryType;
  /** Permission bits from the header (exec bits are dropped on extraction). */
  mode: number;
  /** A file's bytes; empty for everything else. */
  data: Uint8Array;
  /** A file over the one-file limit: its size, and no bytes. */
  tooBig?: number;
}

export interface TarLimits {
  /** Bytes after gunzip, in all. */
  maxUnpackedBytes: number;
  /** Headers of every kind. */
  maxEntries: number;
  /** One file. */
  maxFileBytes: number;
}

export class TarError extends Error {}

/** The pax global header's comment: GitHub puts the commit SHA there. */
export interface TarResult {
  entries: TarEntry[];
  comment?: string;
}

const BLOCK = 512;
const dec = new TextDecoder('utf-8', { fatal: false });

function str(b: Uint8Array, start: number, len: number): string {
  const slice = b.subarray(start, start + len);
  const nul = slice.indexOf(0);
  return dec.decode(nul === -1 ? slice : slice.subarray(0, nul));
}

function octal(b: Uint8Array, start: number, len: number, what: string): number {
  if ((b[start]! & 0x80) !== 0) throw new TarError(`${what} is in a format this reader refuses`);
  const s = str(b, start, len).trim();
  if (s === '') return 0;
  if (!/^[0-7]+$/.test(s)) throw new TarError(`a header's ${what} isn't a number`);
  return Number.parseInt(s, 8);
}

function checksumOk(h: Uint8Array): boolean {
  const want = octal(h, 148, 8, 'checksum');
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]!;
  return sum === want;
}

/** Pax records: "<len> <key>=<value>\n", repeated. */
function paxRecords(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  const text = dec.decode(data);
  let i = 0;
  while (i < text.length) {
    const sp = text.indexOf(' ', i);
    if (sp === -1) break;
    const len = Number(text.slice(i, sp));
    if (!Number.isInteger(len) || len <= 0) throw new TarError('a pax header is malformed');
    const rec = text.slice(sp + 1, i + len - 1);
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

/** Gunzips (capped) and reads every entry. Throws `TarError` on anything malformed or too big. */
export function readTarGz(gz: Uint8Array, limits: TarLimits): TarResult {
  let tar: Buffer;
  try {
    tar = gunzipSync(gz, { maxOutputLength: limits.maxUnpackedBytes });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError)
      throw new TarError(`it unpacks to more than ${mb(limits.maxUnpackedBytes)}`);
    throw new TarError('it isn’t a gzipped archive');
  }
  return readTar(tar, limits);
}

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

export function readTar(tar: Uint8Array, limits: TarLimits): TarResult {
  const entries: TarEntry[] = [];
  let comment: string | undefined;
  let longName: string | undefined;
  let pax: Record<string, string> = {};
  let off = 0;
  let headers = 0;
  while (off + BLOCK <= tar.length) {
    const h = tar.subarray(off, off + BLOCK);
    if (h.every((x) => x === 0)) break; // end of archive
    if (++headers > limits.maxEntries)
      throw new TarError(`it has more than ${limits.maxEntries} files`);
    if (!checksumOk(h)) throw new TarError('a header is damaged');
    const size = octal(h, 124, 12, 'size');
    const flag = String.fromCharCode(h[156]!);
    const dataStart = off + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new TarError('it ends in the middle of a file');
    const data = tar.subarray(dataStart, dataEnd);
    off = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (flag === 'x' || flag === 'g') {
      if (size > 64 * 1024) throw new TarError('a pax header is too big');
      const recs = paxRecords(data);
      if (flag === 'g') {
        if (recs.comment) comment = recs.comment;
      } else pax = recs;
      continue;
    }
    if (flag === 'L' || flag === 'K') {
      if (size > 4096) throw new TarError('a long name is too long');
      if (flag === 'L') longName = str(data, 0, data.length);
      continue;
    }
    const prefix = str(h, 257, 6).startsWith('ustar') ? str(h, 345, 155) : '';
    const name = str(h, 0, 100);
    const path = pax.path ?? longName ?? (prefix ? `${prefix}/${name}` : name);
    pax = {};
    longName = undefined;
    const type: EntryType =
      flag === '0' || flag === '\0' || flag === '7'
        ? 'file'
        : flag === '5'
          ? 'dir'
          : flag === '2'
            ? 'symlink'
            : flag === '1'
              ? 'hardlink'
              : 'other';
    if (type === 'file' && size > limits.maxFileBytes) {
      // Kept as an entry with no bytes, so the review can say what was left out.
      entries.push({ path, type: 'file', mode: 0, data: new Uint8Array(), tooBig: size });
      continue;
    }
    entries.push({
      path,
      type,
      mode: octal(h, 100, 8, 'mode'),
      data: type === 'file' ? new Uint8Array(data) : new Uint8Array(),
    });
  }
  return { entries, ...(comment && { comment }) };
}
