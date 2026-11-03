/**
 * Making Claude's SVG safe to keep and show (ADR-080). A loop's picture is drawn by Claude from
 * the loop's own words and moodboard, which anyone could have written, so the SVG is treated as
 * untrusted: it's parsed with a strict allowlist and written out again from what was understood,
 * never passed through. Anything outside the list (scripts, styles, text, foreign objects, event
 * handlers, links, images, entities, comments, any `url()` but a local `#id`) fails the whole
 * picture rather than being cut out, so a half-understood drawing is never shown.
 *
 * Plain functions, no Node imports.
 */

/** Every picture is drawn on this square. */
export const VIEWBOX = 64;
/** Size and complexity budget: a mark, not an illustration. */
export const SVG_CAPS = { chars: 7000, elements: 160, depth: 8, attrChars: 2400 } as const;

const ELEMENTS = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'defs',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
]);

const ATTRS = new Set([
  'id',
  'd',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fx',
  'fy',
  'width',
  'height',
  'points',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-miterlimit',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'fill-rule',
  'clip-rule',
  'clip-path',
  'transform',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientUnits',
  'gradientTransform',
]);

/** Attributes whose value may be a paint: a colour, none, currentColor or `url(#id)`. */
const PAINT = new Set(['fill', 'stroke', 'stop-color']);
const COLOR = /^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|none|currentColor|white|black|transparent)$/;
const LOCAL_URL = /^url\(#([A-Za-z][A-Za-z0-9_-]{0,40})\)$/;
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,40}$/;
/** Geometry and transforms: numbers, letters for path commands and functions, a few marks. */
const GEOMETRY = /^[0-9eE.,+\- \n\tA-Za-z()%]*$/;
const KEYWORD = /^[A-Za-z-]{1,20}$/;
const TRANSFORM = /^((matrix|translate|scale|rotate|skewX|skewY)\([0-9eE.,+\- ]*\)\s*)+$/;

export type SvgResult = { ok: true; svg: string; colors: string[] } | { ok: false; reason: string };

interface Node {
  name: string;
  attrs: [string, string][];
  children: Node[];
}

/** Lowercase `#rrggbb`, or the value as it was for keywords. */
export function normalHex(c: string): string {
  const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(c);
  if (m) return `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toLowerCase();
  return /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : c;
}

function checkAttr(el: string, name: string, value: string): string | undefined {
  if (!ATTRS.has(name)) return `attribute ${name} isn't allowed`;
  if (value.length > SVG_CAPS.attrChars) return `${name} is too long`;
  if (PAINT.has(name)) {
    if (COLOR.test(value) || LOCAL_URL.test(value)) return undefined;
    return `${name}="${value.slice(0, 20)}" isn't a plain colour`;
  }
  if (name === 'clip-path') return LOCAL_URL.test(value) ? undefined : 'clip-path must be url(#id)';
  if (name === 'id') return ID.test(value) ? undefined : 'a bad id';
  if (name === 'transform' || name === 'gradientTransform')
    return TRANSFORM.test(value.trim()) ? undefined : `${name} isn't a plain transform`;
  if (
    name === 'stroke-linecap' ||
    name === 'stroke-linejoin' ||
    name === 'fill-rule' ||
    name === 'clip-rule' ||
    name === 'gradientUnits'
  )
    return KEYWORD.test(value) ? undefined : `${name} isn't a keyword`;
  if (/url|script|data:|javascript|expression/i.test(value)) return `${name} has a link in it`;
  if (!GEOMETRY.test(value)) return `${name} on ${el} has odd characters`;
  return undefined;
}

const ATTR_RE = /\s*([A-Za-z][A-Za-z0-9:-]*)\s*=\s*(?:"([^"<>&]*)"|'([^'<>&]*)')/y;

/** Parses the SVG into nodes, or says why it can't. */
function parse(src: string): Node | string {
  const stack: Node[] = [];
  let root: Node | undefined;
  let elements = 0;
  let i = 0;
  // An XML declaration is fine; nothing else before the root.
  src = src.trim().replace(/^<\?xml[^>]{0,200}\?>\s*/, '');
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const text = (lt === -1 ? src.slice(i) : src.slice(i, lt)).trim();
    if (text) return 'text outside a tag';
    if (lt === -1) break;
    if (src.startsWith('</', lt)) {
      const m = /^<\/([A-Za-z]+)\s*>/.exec(src.slice(lt));
      if (!m) return 'a broken closing tag';
      const open = stack.pop();
      if (!open || open.name !== m[1]) return `</${m[1]}> doesn't match`;
      i = lt + m[0].length;
      continue;
    }
    if (src.startsWith('<!', lt) || src.startsWith('<?', lt)) return 'comments and declarations';
    const name = /^<([A-Za-z]+)/.exec(src.slice(lt))?.[1];
    if (!name) return 'a broken tag';
    if (!ELEMENTS.has(name)) return `<${name}> isn't allowed`;
    if (++elements > SVG_CAPS.elements) return 'too many shapes';
    let j = lt + 1 + name.length;
    const attrs: [string, string][] = [];
    while (true) {
      ATTR_RE.lastIndex = j;
      const m = ATTR_RE.exec(src);
      if (!m) break;
      const attr = m[1]!;
      const value = (m[2] ?? m[3] ?? '').trim();
      j = ATTR_RE.lastIndex;
      // The root's namespace, version and size are written fresh; drop them here.
      if (
        name === 'svg' &&
        /^(xmlns(:\w+)?|version|viewBox|width|height|preserveAspectRatio)$/.test(attr)
      )
        continue;
      if (attrs.some(([a]) => a === attr)) return `${attr} twice`;
      const bad = checkAttr(name, attr, value);
      if (bad) return bad;
      attrs.push([attr, value]);
    }
    const end = /^\s*(\/?)>/.exec(src.slice(j));
    if (!end) return `<${name}> has something that isn't an attribute`;
    const node: Node = { name, attrs, children: [] };
    const parent = stack.at(-1);
    if (!parent) {
      if (root) return 'more than one root';
      if (name !== 'svg') return 'the root must be <svg>';
      root = node;
    } else {
      if (name === 'svg') return 'a nested <svg>';
      parent.children.push(node);
    }
    i = j + end[0].length;
    if (!end[1]) {
      stack.push(node);
      if (stack.length > SVG_CAPS.depth) return 'nested too deep';
    }
  }
  if (stack.length) return `<${stack.at(-1)!.name}> isn't closed`;
  return root ?? 'no <svg>';
}

function write(node: Node, out: string[], colors: Set<string>): void {
  const attrs = node.attrs
    .map(([k, v]) => {
      if (PAINT.has(k) && v.startsWith('#')) {
        const hex = normalHex(v);
        colors.add(hex);
        return ` ${k}="${hex}"`;
      }
      return ` ${k}="${v}"`;
    })
    .join('');
  if (!node.children.length) {
    out.push(`<${node.name}${attrs}/>`);
    return;
  }
  out.push(`<${node.name}${attrs}>`);
  for (const c of node.children) write(c, out, colors);
  out.push(`</${node.name}>`);
}

/**
 * Checks Claude's SVG and writes it out clean: the root gets a fixed 64 × 64 viewBox, every
 * element and attribute is from the list, and colours come out as lowercase `#rrggbb`.
 */
export function sanitizeSvg(src: unknown): SvgResult {
  if (typeof src !== 'string' || !src.trim()) return { ok: false, reason: 'no SVG' };
  if (src.length > SVG_CAPS.chars) return { ok: false, reason: 'the SVG is too big' };
  const root = parse(src);
  if (typeof root === 'string') return { ok: false, reason: root };
  if (!root.children.length) return { ok: false, reason: 'an empty drawing' };
  // Every url(#id) points at something defined in the drawing.
  const ids = new Set<string>();
  const walk = (n: Node, f: (n: Node) => void) => {
    f(n);
    for (const c of n.children) walk(c, f);
  };
  walk(root, (n) => {
    for (const [k, v] of n.attrs) if (k === 'id') ids.add(v);
  });
  let dangling: string | undefined;
  walk(root, (n) => {
    for (const [, v] of n.attrs) {
      const ref = LOCAL_URL.exec(v)?.[1];
      if (ref && !ids.has(ref)) dangling = ref;
    }
  });
  if (dangling) return { ok: false, reason: `url(#${dangling}) points at nothing` };
  const out: string[] = [];
  const colors = new Set<string>();
  for (const c of root.children) write(c, out, colors);
  const attrs = root.attrs.map(([k, v]) => ` ${k}="${v}"`).join('');
  return {
    ok: true,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEWBOX} ${VIEWBOX}"${attrs}>${out.join('')}</svg>`,
    colors: [...colors],
  };
}

/** The drawing's inside, for laying it over a field: everything between the root's tags. */
export function svgInner(svg: string): string {
  return svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
}
