import { execFile } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join, posix, sep } from 'node:path';
import { promisify } from 'node:util';
import { canonicalize } from '../guards/paths.js';
import { previewPolicy } from '../starting/preview-policy.js';
import { listWork } from './list.js';
import { isPlaceholder } from './placeholder.js';
import { kindOf, rendered, renderWork } from './render.js';

/**
 * A copy of a piece of work that opens anywhere (ADR-150): on a phone, in Mail, on a Mac without
 * In the Loop. A page, deck or document becomes one HTML file with its styles, scripts, fonts and
 * pictures inside it. A page that links to others of the loop's becomes a zip of them all. A
 * sheet, picture or PDF is itself. Made on this Mac; nothing is uploaded.
 */
export interface WorkCopy {
  /** Where the copy is, for the shell to share or save. */
  path: string;
  /** What to call it, e.g. "Crumb and Co.html". */
  name: string;
  /** Parts of the page load other files as it runs, which a copy can't bring. */
  partial?: boolean;
}

/** Past this, Mail and Messages refuse it anyway. */
const MAX_BYTES = 80_000_000;
const MAX_FILES = 60;
const TOO_BIG = 'This is too big to send as one file.';

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.json': 'application/json',
};

const VALUE = String.raw`(?:"([^"]*)"|'([^']*)'|([^\s>]+))`;

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(String.raw`\s${name}\s*=\s*${VALUE}`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').replace(/&amp;/g, '&') : undefined;
}

function setAttr(tag: string, name: string, value: string): string {
  return tag.replace(
    new RegExp(String.raw`(\s${name}\s*=\s*)${VALUE}`, 'i'),
    (_m, before: string) => `${before}"${value.replace(/"/g, '&quot;')}"`,
  );
}

const hashOf = (ref: string) => ref.match(/#.*$/)?.[0] ?? '';

class Packer {
  private bytes = 0;
  partial = false;
  /** Files of the loop's that a page links to, so they have to come along. */
  linked = new Set<string>();
  private readonly root: string;
  constructor(site: string) {
    this.root = canonicalize(site);
  }

  /** The site path a reference names from the file it's in; undefined if remote, gone or outside. */
  resolve(ref: string, from: string): string | undefined {
    const bare = ref.trim().split(/[?#]/)[0]!;
    if (!bare || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(bare)) return undefined;
    let decoded: string;
    try {
      decoded = decodeURIComponent(bare);
    } catch {
      return undefined;
    }
    let rel = decoded.startsWith('/')
      ? posix.normalize(decoded.slice(1))
      : posix.normalize(posix.join(posix.dirname(from), decoded));
    if (rel === '.' || rel.endsWith('/')) rel = posix.join(rel, 'index.html');
    return this.inside(rel);
  }

  /**
   * A site path as the real file's own (`../site/menu.html` is `menu.html`), with the bounds of the
   * site's server: inside site/, no dotfiles, links followed first. Undefined for anything else.
   */
  inside(rel: string): string | undefined {
    const full = this.full(rel);
    if (!full.startsWith(this.root + sep)) return undefined;
    const inner = full.slice(this.root.length + 1).split(sep);
    if (inner.some((p) => p.startsWith('.'))) return undefined;
    if (!existsSync(full) || !statSync(full).isFile()) return undefined;
    return inner.join('/');
  }

  full(rel: string): string {
    return canonicalize(join(this.root, rel));
  }

  read(rel: string): Buffer {
    const full = this.full(rel);
    this.bytes += statSync(full).size;
    if (this.bytes > MAX_BYTES) throw new Error(TOO_BIG);
    return readFileSync(full);
  }

  dataUri(rel: string): string {
    const type = MIME[extname(rel).toLowerCase()] ?? 'application/octet-stream';
    return `data:${type};base64,${this.read(rel).toString('base64')}`;
  }

  css(text: string, from: string, seen: string[] = []): string {
    return text
      .replace(
        /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?([^;]*);/gi,
        (all, ref: string, media: string) => {
          const rel = this.resolve(ref, from);
          if (!rel) return all;
          if (seen.includes(rel)) return '';
          const inner = this.css(this.read(rel).toString('utf8'), rel, [...seen, rel]);
          return media.trim() ? `@media ${media.trim()}{${inner}}` : inner;
        },
      )
      .replace(
        /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi,
        (all, a?: string, b?: string, c?: string) => {
          const rel = this.resolve(a ?? b ?? c ?? '', from);
          return rel ? `url("${this.dataUri(rel)}")` : all;
        },
      );
  }

  /** Files a script names (img.src = 'art/2.png') come along; its module imports can't. */
  js(text: string, page: string): string {
    if (/\b(?:import|from)\s*\(?\s*["'`]\.{0,2}\//.test(text)) this.partial = true;
    return text
      .replace(
        /(["'`])([\w./ -]+\.(?:png|jpe?g|gif|webp|avif|svg|json|mp3|wav|m4a|mp4|webm))\1/gi,
        (all, q: string, ref: string) => {
          const rel = this.resolve(ref, page);
          return rel ? q + this.dataUri(rel) + q : all;
        },
      )
      .replace(/<\/(script)/gi, '<\\/$1');
  }

  private script(open: string, code: string, page: string, last: string[]): string {
    const type = attr(open, 'type');
    // Data for the page (JSON, a template), not code.
    if (type && !/javascript|module/i.test(type)) return `${open}${code}</script>`;
    const src = attr(open, 'src');
    if (src === undefined) return `${open}${this.js(code, page)}</script>`;
    const rel = this.resolve(src, page);
    if (!rel) return `${open}${code}</script>`;
    const bare = open.replace(
      /\s(?:src|defer|async|integrity|crossorigin)(?=[\s=>])(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi,
      '',
    );
    const inline = `${bare}${this.js(this.read(rel).toString('utf8'), page)}</script>`;
    // An inline script runs where it stands: one that waited for the page still has to.
    if (!/\s(?:defer|async)(?=[\s=>])/i.test(open)) return inline;
    last.push(inline);
    return '';
  }

  private link(tag: string, page: string): string {
    const rel = this.resolve(attr(tag, 'href') ?? '', page);
    if (!rel) return tag;
    const kind = (attr(tag, 'rel') ?? '').toLowerCase();
    if (kind.includes('stylesheet')) {
      const media = attr(tag, 'media');
      const css = this.css(this.read(rel).toString('utf8'), rel, [rel]);
      return `<style${media ? ` media="${media}"` : ''}>${css.replace(/<\/style/gi, '<\\/style')}</style>`;
    }
    // Preloads and manifests point at files that are inside the page now.
    return kind.includes('icon') ? setAttr(tag, 'href', this.dataUri(rel)) : '';
  }

  private tag(all: string, page: string, rewrite: (rel: string) => string): string {
    const name = all.match(/^<([a-z0-9]+)/i)?.[1]?.toLowerCase() ?? '';
    if (name === 'link') return this.link(all, page);
    // Its own policy was for files beside it. They're inside it now, where that would block them.
    if (name === 'meta' && /^content-security-policy$/i.test(attr(all, 'http-equiv')?.trim() ?? ''))
      return '';
    let tag = all;
    const style = attr(tag, 'style');
    if (style && /url\(/i.test(style))
      tag = setAttr(tag, 'style', this.css(style.replace(/&quot;/g, '"'), page));
    if (name === 'a' || name === 'area' || name === 'iframe') {
      const key = name === 'iframe' ? 'src' : 'href';
      const ref = attr(tag, key) ?? '';
      const rel = this.resolve(ref, page);
      if (!rel) return tag;
      this.linked.add(rel);
      return setAttr(tag, key, rewrite(rel) + hashOf(ref));
    }
    const svg = name === 'image' || name === 'use';
    for (const key of ['src', 'poster', 'data', ...(svg ? ['href', 'xlink:href'] : [])]) {
      const ref = attr(tag, key);
      const rel = ref ? this.resolve(ref, page) : undefined;
      if (rel) tag = setAttr(tag, key, this.dataUri(rel) + (name === 'use' ? hashOf(ref!) : ''));
    }
    const srcset = attr(tag, 'srcset');
    if (srcset && !srcset.includes('data:')) {
      const parts = srcset.split(',').map((part) => {
        const [ref = '', ...size] = part.trim().split(/\s+/);
        const rel = this.resolve(ref, page);
        return [rel ? this.dataUri(rel) : ref, ...size].join(' ');
      });
      tag = setAttr(tag, 'srcset', parts.join(', '));
    }
    return tag;
  }

  /** One page with everything it uses inside it. rewrite gives a linked file's new address. */
  html(text: string, page: string, rewrite: (rel: string) => string): string {
    const last: string[] = [];
    const out = text.replace(
      /<!--[\s\S]*?-->|(<script\b[^>]*>)([\s\S]*?)<\/script\s*>|(<style\b[^>]*>)([\s\S]*?)<\/style\s*>|<[a-z](?:"[^"]*"|'[^']*'|[^>"'])*>/gi,
      (all, script?: string, code?: string, style?: string, css?: string) => {
        // Notes the builder left itself are nobody else's to read.
        if (all.startsWith('<!--')) return '';
        if (script) return this.script(script, code ?? '', page, last);
        if (style) return `${style}${this.css(css ?? '', page)}</style>`;
        return this.tag(all, page, rewrite);
      },
    );
    if (!last.length) return out;
    const end = out.toLowerCase().lastIndexOf('</body>');
    return end < 0 ? out + last.join('') : out.slice(0, end) + last.join('') + out.slice(end);
  }
}

/** Where a file of the site goes in the copy: a rendered one becomes a page. */
const outName = (rel: string) => (rendered(rel) ? `${rel}.html` : rel);
const isPage = (rel: string) => rendered(rel) || /\.html?$/i.test(rel);
/** Files that can't run anything when opened: all a sealed copy brings beside its pages. */
const INERT =
  /\.(?:png|jpe?g|gif|webp|avif|ico|pdf|csv|txt|json|mp3|wav|m4a|mp4|webm|woff2?|ttf|otf)$/i;

/** A title as a file name: no slashes or colons, never hidden, not endless. */
export function fileTitle(title: string): string {
  const clean = title
    .replace(/[/\\:*?"<>|\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+/, '')
    .slice(0, 80)
    .trim();
  return clean || 'In the Loop';
}

/** Every page of a copy that may not reach the network says so itself: no server does it here. */
const SEALED =
  "<meta http-equiv=\"content-security-policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src data:; form-action 'none'; base-uri 'none'\">";

/**
 * The policy goes before anything of the page's own but its doctype. A `<head>` found by searching
 * could be text in a script, which would leave the page running without it.
 */
function seal(html: string): string {
  const doctype = html.match(/^\s*<!doctype[^>]*>/i)?.[0] ?? '';
  return doctype + SEALED + html.slice(doctype.length);
}

/** How long a copy stays: the share menu may still be reading one while the next is made. */
const KEEP_MS = 24 * 60 * 60_000;

/** A new folder for one copy, so no copy ever changes another's file. Old ones are cleared. */
function freshFolder(copies: string): string {
  mkdirSync(copies, { recursive: true });
  for (const e of readdirSync(copies)) {
    const old = join(copies, e);
    if (Date.now() - statSync(old).mtimeMs > KEEP_MS) rmSync(old, { recursive: true, force: true });
  }
  return mkdtempSync(join(copies, 'copy-'));
}

export async function copyWork(
  projectDir: string,
  path: string,
  loopTitle: string,
): Promise<WorkCopy> {
  const site = join(projectDir, 'site');
  const item = listWork(site).find((i) => i.path === path);
  if (!item) throw new Error('That piece of work isn’t there any more.');
  const pack = new Packer(site);
  const start = pack.inside(path);
  if (!start) throw new Error('That piece of work isn’t there any more.');
  // A loop copied from an unreviewed link runs a stranger's page: the preview keeps it off the
  // network, and so does its copy.
  const sealed = previewPolicy(projectDir) !== undefined;
  const outDir = freshFolder(join(projectDir, '.inloop', 'copies'));
  const title = fileTitle(path === 'index.html' ? loopTitle : item.title);

  const kind = kindOf(path);
  if (kind === 'sheet' || kind === 'image' || kind === 'pdf') {
    // An SVG can hold scripts, which run when it's opened by itself but never as a picture.
    if (sealed && !INERT.test(path)) {
      const name = `${title}.html`;
      writeFileSync(
        join(outDir, name),
        `<!doctype html>${SEALED}<img src="${pack.dataUri(start)}">`,
      );
      return { path: join(outDir, name), name };
    }
    const name = title + extname(path).toLowerCase();
    copyFileSync(pack.full(start), join(outDir, name));
    return { path: join(outDir, name), name };
  }

  const made = new Map<string, string | Buffer>();
  const queue = [start];
  while (queue.length) {
    const rel = queue.shift()!;
    if (made.has(rel)) continue;
    if (made.size >= MAX_FILES) throw new Error(TOO_BIG);
    if (!isPage(rel)) {
      if (sealed && !INERT.test(rel)) continue;
      made.set(rel, pack.read(rel));
      continue;
    }
    const source = pack.read(rel).toString('utf8');
    if (rel !== start && isPlaceholder(source)) continue;
    const page = rendered(rel) ? renderWork(pack.full(rel), source, { projectDir }) : source;
    pack.linked.clear();
    const from = posix.dirname(outName(rel));
    let html = pack.html(page, rel, (to) =>
      posix.relative(from, outName(to)).split('/').map(encodeURIComponent).join('/'),
    );
    if (sealed) html = seal(html);
    made.set(rel, html);
    queue.push(...pack.linked);
  }

  const partial = pack.partial ? { partial: true } : {};
  if (made.size === 1) {
    const name = `${title}.html`;
    writeFileSync(join(outDir, name), made.get(start)!);
    return { path: join(outDir, name), name, ...partial };
  }
  const folder = join(outDir, title);
  for (const [rel, data] of made) {
    const to = join(folder, outName(rel));
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, data);
  }
  const name = `${title}.zip`;
  await promisify(execFile)('/usr/bin/zip', ['-qr', name, '--', basename(folder)], { cwd: outDir });
  rmSync(folder, { recursive: true, force: true });
  return { path: join(outDir, name), name, ...partial };
}
