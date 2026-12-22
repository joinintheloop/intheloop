/**
 * Spreadsheet formulas in `*.csv` sheets (ADR-058). A cell that starts with `=` is a formula, as in
 * Excel, Numbers and Google Sheets (which all read formulas from CSV): `=B4*12`, `=SUM(C2:C13)`,
 * `=assumptions!B3`, where `assumptions` is the sibling `assumptions.csv`. The stage shows the
 * worked-out value, so a model can keep its assumptions on their own sheet and every number
 * traceable to them, instead of typed-in results.
 *
 * Deliberately small: arithmetic, comparisons, `&`, cell and range references (also across
 * sheets in the same folder), and the handful of functions a small-business model uses. Anything
 * else is `#NAME?`, shown in red and reported by the renderers' checks, so the builder sees it.
 */

export type Format = 'currency' | 'percent' | 'number';
export type CellError = '#REF!' | '#DIV/0!' | '#NAME?' | '#VALUE!' | '#CYCLE!' | '#ERROR!';
export interface Num {
  n: number;
  f: Format;
  /** For money: its symbol, `$` when not given. */
  cur?: string;
}
export type Value = Num | string | boolean | { err: CellError };

export interface Cell {
  /** What the sheet shows. */
  text: string;
  /** The formula, when the cell has one. */
  formula?: string;
  /** A formula's value at full precision, for export (`$0.3333333333`), unrounded. */
  exact?: string;
  error?: CellError;
  numeric: boolean;
}

/** Reads a sibling sheet by name (no extension), or undefined when there's none. */
export type SheetLoader = (name: string) => string[][] | undefined;

const isErr = (v: Value): v is { err: CellError } => typeof v === 'object' && 'err' in v;
const isNum = (v: Value): v is Num => typeof v === 'object' && 'n' in v;
const err = (e: CellError) => ({ err: e });

/** A plain cell's value: `$1,200` is currency, `45%` a percent, `1,200` a number, else text. */
export function literal(raw: string): Value {
  const s = raw.trim();
  if (!s) return '';
  const m = /^(-)?\s*([$€£])?\s*(-)?([\d,]*\.?\d+)\s*(%)?$/.exec(s);
  if (m && (!m[4]!.includes(',') || /^\d{1,3}(,\d{3})*(\.\d+)?$/.test(m[4]!))) {
    const n = Number(m[4]!.replace(/,/g, '')) * (m[1] || m[3] ? -1 : 1);
    if (m[5]) return { n: n / 100, f: 'percent' };
    return m[2] ? { n, f: 'currency', cur: m[2] } : { n, f: 'number' };
  }
  if (/^(true|false)$/i.test(s)) return s.toLowerCase() === 'true';
  return s;
}

export function formatValue(v: Value): string {
  if (isErr(v)) return v.err;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'string') return v;
  if (!Number.isFinite(v.n)) return '#VALUE!';
  const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
  if (v.f === 'percent') {
    const p = round(v.n * 100, 1);
    return `${p.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
  }
  const n = round(v.n, 2);
  const whole = Number.isInteger(n);
  const body = Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
  if (v.f === 'currency') return `${n < 0 ? '-' : ''}${v.cur ?? '$'}${body}`;
  return `${n < 0 ? '-' : ''}${body}`;
}

/** A value at full precision, for another spreadsheet app to read back exactly. */
export function exactValue(v: Value): string {
  if (!isNum(v)) return formatValue(v);
  if (v.f === 'percent') return `${v.n * 100}%`;
  if (v.f === 'currency') return `${v.n < 0 ? '-' : ''}${v.cur ?? '$'}${Math.abs(v.n)}`;
  return String(v.n);
}

// ── tokens and parsing ──────────────────────────────────────────────────────────────────────

type Tok =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'ref'; sheet?: string; a: string; b?: string }
  | { t: 'name'; v: string }
  | { t: 'op'; v: string };

const REF = String.raw`\$?[A-Z]{1,3}\$?\d+`;
const SHEET = String.raw`(?:'([^']+)'|([A-Za-z_][\w.-]*))!`;
const REF_RE = new RegExp(`^(?:${SHEET})?(${REF})(?::(${REF}))?`, 'i');
const CELL_MINUS = /^([A-Z]{1,3}\d+)-/i;

function tokenize(src: string, isSheet: (name: string) => boolean): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^\d*\.?\d+/.exec(rest);
    if (num && !/^\d+[A-Z]/i.test(rest)) {
      out.push({ t: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let s = '';
      while (j < src.length) {
        if (src[j] === '"' && src[j + 1] === '"') {
          s += '"';
          j += 2;
        } else if (src[j] === '"') break;
        else s += src[j++];
      }
      if (j >= src.length) throw new Error('unclosed string');
      out.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    const ref = REF_RE.exec(rest);
    if (ref && !/^[A-Z]+\d+\s*\(/i.test(rest)) {
      // `B17-model!G14` is B17 minus a cell of `model`, unless there's a sheet `B17-model` (#305).
      const minus = ref[2] && !isSheet(ref[2]) ? CELL_MINUS.exec(ref[2]) : null;
      if (minus) {
        out.push({ t: 'ref', a: minus[1]!.toUpperCase() });
        i += minus[1]!.length;
        continue;
      }
      const sheet = ref[1] ?? ref[2];
      out.push({
        t: 'ref',
        ...(sheet && { sheet }),
        a: ref[3]!.replace(/\$/g, '').toUpperCase(),
        ...(ref[4] && { b: ref[4].replace(/\$/g, '').toUpperCase() }),
      });
      i += ref[0].length;
      continue;
    }
    const name = /^[A-Za-z_][\w.]*/.exec(rest);
    if (name) {
      out.push({ t: 'name', v: name[0].toUpperCase() });
      i += name[0].length;
      continue;
    }
    const op = /^(<>|<=|>=|[-+*/^&=<>(),%:])/.exec(rest);
    if (op) {
      out.push({ t: 'op', v: op[0] });
      i += op[0].length;
      continue;
    }
    throw new Error(`unexpected "${c}"`);
  }
  return out;
}

type Node =
  | { k: 'lit'; v: Value }
  | { k: 'ref'; sheet?: string; a: string; b?: string }
  | { k: 'un'; op: string; x: Node }
  | { k: 'bin'; op: string; l: Node; r: Node }
  | { k: 'call'; name: string; args: Node[] };

function parse(src: string, isSheet: (name: string) => boolean): Node {
  const toks = tokenize(src, isSheet);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.t === 'op' && (peek() as { v: string }).v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new Error(`expected ${v}`);
    p++;
  };
  const LEVELS = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']];
  const binary = (level: number): Node => {
    if (level === LEVELS.length) return unary();
    let left = binary(level + 1);
    while (peek()?.t === 'op' && LEVELS[level]!.includes((peek() as { v: string }).v)) {
      const op = (toks[p++] as { v: string }).v;
      left = { k: 'bin', op, l: left, r: binary(level + 1) };
    }
    return left;
  };
  const unary = (): Node => {
    if (isOp('-') || isOp('+')) {
      const op = (toks[p++] as { v: string }).v;
      return { k: 'un', op, x: unary() };
    }
    let x = primary();
    while (isOp('%')) {
      p++;
      x = { k: 'un', op: '%', x };
    }
    return x;
  };
  const primary = (): Node => {
    const t = toks[p++];
    if (!t) throw new Error('unexpected end');
    if (t.t === 'num') return { k: 'lit', v: { n: t.v, f: 'number' } };
    if (t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'ref')
      return { k: 'ref', ...(t.sheet && { sheet: t.sheet }), a: t.a, ...(t.b && { b: t.b }) };
    if (t.t === 'name') {
      if (isOp('(')) {
        p++;
        const args: Node[] = [];
        if (!isOp(')')) {
          args.push(binary(0));
          while (isOp(',')) {
            p++;
            args.push(binary(0));
          }
        }
        expect(')');
        return { k: 'call', name: t.v, args };
      }
      if (t.v === 'TRUE' || t.v === 'FALSE') return { k: 'lit', v: t.v === 'TRUE' };
      return { k: 'lit', v: err('#NAME?') };
    }
    if (t.v === '(') {
      const x = binary(0);
      expect(')');
      return x;
    }
    throw new Error(`unexpected "${t.v}"`);
  };
  const node = binary(0);
  if (p < toks.length) throw new Error('unexpected input after the formula');
  return node;
}

// ── evaluation ──────────────────────────────────────────────────────────────────────────────

function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function splitRef(ref: string): { col: number; row: number } {
  const m = /^([A-Z]+)(\d+)$/.exec(ref)!;
  return { col: colIndex(m[1]!), row: Number(m[2]) - 1 };
}

const toNum = (v: Value): Num | { err: CellError } => {
  if (isErr(v)) return v;
  if (isNum(v)) return v;
  if (typeof v === 'boolean') return { n: v ? 1 : 0, f: 'number' };
  if (v === '') return { n: 0, f: 'number' };
  const lit = literal(v);
  return isNum(lit) ? lit : err('#VALUE!');
};
const truthy = (v: Value): boolean | { err: CellError } => {
  if (isErr(v)) return v;
  if (typeof v === 'boolean') return v;
  if (isNum(v)) return v.n !== 0;
  return v !== '';
};

/** The format a result takes from its inputs: money stays money, a share of a share stays one. */
function combine(op: string, a: Format, b: Format): Format {
  if (op === '/' && a === 'currency' && b === 'currency') return 'number';
  if (a === 'currency' || b === 'currency') return 'currency';
  if (op === '+' || op === '-')
    return a === 'percent' && b === 'percent' ? 'percent' : a === 'number' ? b : a;
  if (op === '*' && a === 'percent' && b === 'percent') return 'percent';
  return 'number';
}

/**
 * Evaluates every sheet a workbook needs, lazily. `sheet` is the sheet being shown; references
 * to `name!A1` load `name` through `load`.
 */
export class Workbook {
  private grids = new Map<string, string[][] | undefined>();
  private cache = new Map<string, Value>();
  private active = new Set<string>();

  constructor(
    private main: string,
    rows: string[][],
    private load: SheetLoader = () => undefined,
  ) {
    this.grids.set(main.toLowerCase(), rows);
  }

  private grid(sheet: string): string[][] | undefined {
    const key = sheet.toLowerCase().replace(/\.csv$/, '');
    if (!this.grids.has(key)) this.grids.set(key, this.load(key));
    return this.grids.get(key);
  }

  /** The value of one cell, by 0-based row and column. */
  value(sheet: string, row: number, col: number): Value {
    const key = `${sheet.toLowerCase()}!${row}:${col}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    if (this.active.has(key)) return err('#CYCLE!');
    const grid = this.grid(sheet);
    if (!grid) return err('#REF!');
    const raw = grid[row]?.[col] ?? '';
    this.active.add(key);
    let v: Value;
    try {
      v = raw.trim().startsWith('=') ? this.formula(sheet, raw.trim().slice(1)) : literal(raw);
    } finally {
      this.active.delete(key);
    }
    this.cache.set(key, v);
    return v;
  }

  cell(row: number, col: number): Cell {
    const raw = this.grid(this.main)?.[row]?.[col] ?? '';
    const v = this.value(this.main, row, col);
    const formula = raw.trim().startsWith('=') ? raw.trim() : undefined;
    return {
      text: formula ? formatValue(v) : raw,
      ...(formula && { formula, exact: exactValue(v) }),
      ...(isErr(v) && { error: v.err }),
      numeric: isNum(v),
    };
  }

  private formula(sheet: string, src: string): Value {
    let node: Node;
    try {
      node = parse(src, (name) => this.grid(name) !== undefined);
    } catch {
      return err('#ERROR!');
    }
    return this.eval(sheet, node);
  }

  private range(sheet: string, n: { sheet?: string; a: string; b?: string }): Value[] {
    const s = n.sheet ?? sheet;
    const a = splitRef(n.a);
    const b = splitRef(n.b ?? n.a);
    const out: Value[] = [];
    for (let r = Math.min(a.row, b.row); r <= Math.max(a.row, b.row); r++)
      for (let c = Math.min(a.col, b.col); c <= Math.max(a.col, b.col); c++)
        out.push(this.value(s, r, c));
    return out;
  }

  private eval(sheet: string, n: Node): Value {
    switch (n.k) {
      case 'lit':
        return n.v;
      case 'ref': {
        if (n.b) return err('#VALUE!');
        const s = n.sheet ?? sheet;
        if (!this.grid(s)) return err('#REF!');
        const { row, col } = splitRef(n.a);
        const v = this.value(s, row, col);
        // An empty cell reads as 0, as in any spreadsheet.
        return v === '' ? { n: 0, f: 'number' } : v;
      }
      case 'un': {
        const x = toNum(this.eval(sheet, n.x));
        if (isErr(x)) return x;
        if (n.op === '%') return { n: x.n / 100, f: 'percent' };
        return { ...x, n: n.op === '-' ? -x.n : x.n };
      }
      case 'bin':
        return this.binary(sheet, n);
      case 'call':
        return this.call(sheet, n.name, n.args);
    }
  }

  private binary(sheet: string, n: { op: string; l: Node; r: Node }): Value {
    const l = this.eval(sheet, n.l);
    const r = this.eval(sheet, n.r);
    if (isErr(l)) return l;
    if (isErr(r)) return r;
    if (n.op === '&') return formatValue(l) + formatValue(r);
    if (['=', '<>', '<', '>', '<=', '>='].includes(n.op)) {
      const a = isNum(l) ? l.n : typeof l === 'boolean' ? Number(l) : l.toLowerCase();
      const b = isNum(r) ? r.n : typeof r === 'boolean' ? Number(r) : r.toLowerCase();
      switch (n.op) {
        case '=':
          return a === b;
        case '<>':
          return a !== b;
        case '<':
          return a < b;
        case '>':
          return a > b;
        case '<=':
          return a <= b;
        default:
          return a >= b;
      }
    }
    const a = toNum(l);
    const b = toNum(r);
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    const f = combine(n.op, a.f, b.f);
    const cur = f === 'currency' ? (a.f === 'currency' ? a.cur : b.cur) : undefined;
    const num = (v: number): Num => ({ n: v, f, ...(cur && { cur }) });
    switch (n.op) {
      case '+':
        return num(a.n + b.n);
      case '-':
        return num(a.n - b.n);
      case '*':
        return num(a.n * b.n);
      case '/':
        return b.n === 0 ? err('#DIV/0!') : num(a.n / b.n);
      default:
        return { ...a, n: a.n ** b.n };
    }
  }

  /** Numbers from arguments: ranges skip text and blanks, as spreadsheets do. */
  private numbers(sheet: string, args: Node[]): Num[] | { err: CellError } {
    const out: Num[] = [];
    for (const a of args) {
      // A reference, one cell or many, skips text and blanks, as spreadsheets do (Codex review).
      const vals = a.k === 'ref' ? this.range(sheet, a) : [this.eval(sheet, a)];
      for (const v of vals) {
        if (isErr(v)) return v;
        if (isNum(v)) out.push(v);
        else if (a.k !== 'ref') {
          const x = toNum(v);
          if (isErr(x)) return x;
          out.push(x);
        }
      }
    }
    return out;
  }

  private call(sheet: string, name: string, args: Node[]): Value {
    const like = (xs: Num[], n: number): Num => {
      const src = xs.find((x) => x.f !== 'number');
      return { n, f: src?.f ?? 'number', ...(src?.cur && { cur: src.cur }) };
    };
    switch (name) {
      case 'SUM':
      case 'AVERAGE':
      case 'MIN':
      case 'MAX':
      case 'COUNT': {
        const xs = this.numbers(sheet, args);
        if (!Array.isArray(xs)) return xs;
        const ns = xs.map((x) => x.n);
        if (name === 'COUNT') return { n: ns.length, f: 'number' };
        if (name === 'SUM')
          return like(
            xs,
            ns.reduce((s, x) => s + x, 0),
          );
        if (!ns.length) return name === 'AVERAGE' ? err('#DIV/0!') : { n: 0, f: 'number' };
        if (name === 'AVERAGE') return like(xs, ns.reduce((s, x) => s + x, 0) / ns.length);
        return like(xs, name === 'MIN' ? Math.min(...ns) : Math.max(...ns));
      }
      case 'ROUND':
      case 'ROUNDUP':
      case 'ROUNDDOWN': {
        const x = toNum(this.eval(sheet, args[0] ?? { k: 'lit', v: '' }));
        const d = args[1] ? toNum(this.eval(sheet, args[1])) : { n: 0, f: 'number' as const };
        if (isErr(x)) return x;
        if (isErr(d)) return d;
        const m = 10 ** d.n;
        const fn = name === 'ROUND' ? Math.round : name === 'ROUNDUP' ? Math.ceil : Math.floor;
        return { ...x, n: (Math.sign(x.n) * fn(Math.abs(x.n) * m)) / m };
      }
      case 'ABS': {
        const x = toNum(this.eval(sheet, args[0] ?? { k: 'lit', v: '' }));
        return isErr(x) ? x : { ...x, n: Math.abs(x.n) };
      }
      case 'IF': {
        const c = truthy(this.eval(sheet, args[0] ?? { k: 'lit', v: false }));
        if (typeof c === 'object') return c;
        const branch = c ? args[1] : args[2];
        return branch ? this.eval(sheet, branch) : c;
      }
      case 'IFERROR': {
        const v = this.eval(sheet, args[0] ?? { k: 'lit', v: '' });
        return isErr(v) ? this.eval(sheet, args[1] ?? { k: 'lit', v: '' }) : v;
      }
      case 'AND':
      case 'OR': {
        const vs = args.map((a) => truthy(this.eval(sheet, a)));
        const e = vs.find((v) => typeof v === 'object');
        if (e) return e as { err: CellError };
        return name === 'AND' ? vs.every(Boolean) : vs.some(Boolean);
      }
      case 'NOT': {
        const c = truthy(this.eval(sheet, args[0] ?? { k: 'lit', v: false }));
        return typeof c === 'object' ? c : !c;
      }
      default:
        return err('#NAME?');
    }
  }
}
