"""Usage: python3 gen.py [out-dir]

Draws every concept: the wordmark "in the loop" (Figtree 600 outlines, o's rebuilt per concept)
and the standalone mark, on paper and on dark. Writes plain SVG (no fonts, no external refs)."""
import json, math, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '..', 'concepts', 'all')
F = json.load(open(os.path.join(HERE, 'figtree600.json')))  # from glyphs.py: Figtree at weight 600
G = F['glyphs']

PAPER = dict(name='paper', bg='#f3f5f2', ink='#17201d', claude='#2f6f62', you='#e0a422',
             soft='#cfe0da', muted='#8a968f', orb_hi='#b5d8c4', orb_mid='#80b49a', orb_lo='#3f7563')
DARK = dict(name='dark', bg='#141b19', ink='#eef2ee', claude='#67b8a4', you='#e8b03a',
            soft='#2f5c51', muted='#6b7772', orb_hi='#b5d8c4', orb_mid='#80b49a', orb_lo='#3f7563')

XH = 500          # Figtree x-height
O_ADV = G['o']['adv']
O_CX = (G['o']['bounds'][0] + G['o']['bounds'][2]) / 2   # 290.36
R = 259.0         # the o's outer radius (it overshoots x-height and baseline by ~12)
SW = 110.0        # the round stroke of Figtree 600
TRACK = -6        # tightened a touch for display
SPACE = 196


def f(n):
    return f'{n:.1f}'.rstrip('0').rstrip('.')


def P(a, rc, cx, cy):
    """Point on a circle at clock angle a (deg, 0 = 12 o'clock, clockwise)."""
    t = math.radians(a)
    return cx + rc * math.sin(t), cy - rc * math.cos(t)


def arc(cx, cy, rc, a0, a1, sw, col, cap='round', extra=''):
    x0, y0 = P(a0, rc, cx, cy)
    x1, y1 = P(a1, rc, cx, cy)
    large = 1 if (a1 - a0) % 360 > 180 else 0
    return (f'<path d="M{f(x0)} {f(y0)}A{f(rc)} {f(rc)} 0 {large} 1 {f(x1)} {f(y1)}" fill="none" '
            f'stroke="{col}" stroke-width="{f(sw)}" stroke-linecap="{cap}"{extra}/>')


def ring(cx, cy, Ro, sw, col, extra=''):
    return f'<circle cx="{f(cx)}" cy="{f(cy)}" r="{f(Ro - sw / 2)}" fill="none" stroke="{col}" stroke-width="{f(sw)}"{extra}/>'


def disc(cx, cy, r, col, extra=''):
    return f'<circle cx="{f(cx)}" cy="{f(cy)}" r="{f(r)}" fill="{col}"{extra}/>'


def glyph(ch, x, base, col, scale=1.0):
    return (f'<path transform="translate({f(x)} {f(base)}) scale({scale} {-scale})" '
            f'd="{G[ch]["d"]}" fill="{col}"/>')


def smooth(pts, closed=False):
    """Catmull-Rom through points, as cubic beziers."""
    d = f'M{f(pts[0][0])} {f(pts[0][1])}'
    n = len(pts)
    for i in range(n - 1):
        p0 = pts[i - 1] if i > 0 else pts[i]
        p1, p2 = pts[i], pts[i + 1]
        p3 = pts[i + 2] if i + 2 < n else pts[i + 1]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6)
        d += f'C{f(c1[0])} {f(c1[1])} {f(c2[0])} {f(c2[1])} {f(p2[0])} {f(p2[1])}'
    return d


def pen_loop(cx, cy, rx, ry, rot, start, turn, grow, n=72, drift=0):
    """A hand-drawn loop: an ellipse that overshoots its start and drifts outward a little."""
    pts = []
    for i in range(n + 1):
        t = i / n
        a = math.radians(start + turn * t)
        k = 1 + grow * (t - 0.5)
        x, y = rx * k * math.cos(a), ry * k * math.sin(a) - drift * t
        r = math.radians(rot)
        pts.append((cx + x * math.cos(r) - y * math.sin(r), cy + x * math.sin(r) + y * math.cos(r)))
    return smooth(pts), pts[-1]


def cursor(tipx, tipy, h, col, rot=0, line=None):
    pts = [(0, 0), (0, 0.86), (0.22, 0.67), (0.36, 0.98), (0.5, 0.92), (0.37, 0.61), (0.64, 0.61)]
    d = 'M' + 'L'.join(f'{f(x * h)} {f(y * h)}' for x, y in pts) + 'Z'
    lw = line if line else h * 0.09
    return (f'<path transform="translate({f(tipx)} {f(tipy)}) rotate({rot})" d="{d}" fill="{col}" '
            f'stroke="{col}" stroke-width="{f(lw)}" stroke-linejoin="round"/>')


# ── Concepts. Each has: oo(c1, c2, cy, p) for the wordmark's two o's (font units, y down),
#    and mark(p, small) inside a 100 x 100 box. ─────────────────────────────────────────────────

def plain_o(cx, cy, col):
    return ring(cx, cy, R, SW, col)


C = {}


def concept(cid, name, sources, idea, risk):
    def deco(fn):
        C[cid] = dict(id=cid, name=name, sources=sources, idea=idea, risk=risk, **{"pad": 0, **fn()})
        return fn
    return deco


# 1 The Open O: the break. One construction for every size; see openo.py for what uses it.
GAP_C = 45          # the break's centre, clock degrees: half past one
O_STROKE = 0.19     # stroke, as a share of the outer diameter (the wordmark keeps Figtree's own 0.212)
O_DOT = 1.3         # the dot's diameter, as a multiple of the stroke
O_CLEAR = 0.5       # clear space between the dot and each arc end, as a multiple of the stroke
O_CLEAR_SMALL = 0.75  # the same at 16 to 32 px, where antialiasing eats a pixel of it
O_CLEAR_CLOSED = 0.25  # the closed loop: the arc swept shut round the dot, still never touching
O_WORD_DOT = 1.3    # the wordmark keeps the dot, with a tighter break,
O_WORD_CLEAR = 0.3   # so the o still reads as an o and "loop" never reads as "locp"


def open_o_geom(D, sw=None, clear=O_CLEAR, dot=None):
    """The break, for an o of outer diameter D. Returns stroke, centreline radius, dot radius and
    the half-angle (degrees) from the break's centre to each arc end's centre. The arc ends are
    round, so the clearance is measured from the dot's edge to the end cap's edge, straight across."""
    sw = sw if sw is not None else O_STROKE * D
    rc = (D - sw) / 2
    rd = (dot or O_DOT) * sw / 2
    d = rd + sw / 2 + clear * sw
    half = math.degrees(2 * math.asin(min(1, d / (2 * rc))))
    return dict(sw=sw, rc=rc, rd=rd, half=half)


def open_o(cx, cy, D, arc_col, dot_col, sw=None, clear=O_CLEAR, extra_arc='', extra_dot='', theta=GAP_C, dot=None):
    g = open_o_geom(D, sw, clear, dot)
    x, y = P(theta, g['rc'], cx, cy)
    return (arc(cx, cy, g['rc'], theta + g['half'], theta - g['half'] + 360, g['sw'], arc_col, extra=extra_arc)
            + disc(x, y, g['rd'], dot_col, extra=extra_dot))


@concept('open-o', 'The Open O', 'Fable (bet) · Opus (enso, orbit) ',
         'The second o is a loop with a break at half past one, and an amber dot sits in the break: the loop closes when you decide.',
         'A ring with a gap is the power symbol at 16 px; the wide break and the dot inside it are what keep it ours.')
def _():
    def oo(c1, c2, cy, p):
        return plain_o(c1, cy, p['ink']) + open_o(c2, cy, 2 * R, p['claude'], p['you'], sw=SW, clear=O_WORD_CLEAR, dot=O_WORD_DOT)

    def mark(p, small=False):
        return open_o(50, 50, 84, p['claude'], p['you'], clear=O_CLEAR_SMALL if small else O_CLEAR)
    return dict(oo=oo, mark=mark)


@concept('handoff', 'Handoff', 'Opus #1 · Codex #2',
         'Two o\'s side by side: an open ring for the question you bring, a solid sage orb for the work that comes back.',
         'Fable\'s objection: it gives Claude the solid, weightier shape and makes you the outline.')
def _():
    def oo(c1, c2, cy, p):
        return plain_o(c1, cy, p['ink']) + disc(c2, cy, R, p['claude'])

    def mark(p, small=False):
        r = 21.5
        sw = 8.5 if small else 7
        return ring(27, 50, r, sw, p['ink']) + disc(73, 50, r, p['claude'])
    return dict(oo=oo, mark=mark)


@concept('orbit', 'Orbit', 'Opus #3 · Fable #10 (The Stage) · today\'s app icon',
         'The orb goes round the loop between meetings and stops at one point when it is time to meet. The current icon, cleaned up.',
         'A dot on a ring is every loading spinner; it says "busy" before it says "meeting".')
def _():
    def oo(c1, c2, cy, p):
        rc = R - SW / 2
        x, y = P(45, rc, c2, cy)
        return (plain_o(c1, cy, p['ink']) + ring(c2, cy, R, SW, p['claude'])
                + disc(x, y, SW * 0.95, p['bg']) + disc(x, y, SW * 0.68, p['you']))

    def mark(p, small=False):
        sw = 13 if small else 11
        rc = 34
        x, y = P(45, rc, 50, 50)
        return (ring(50, 50, rc + sw / 2, sw, p['claude']) + disc(x, y, sw * 1.05, p['bg'])
                + disc(x, y, sw * 0.78, p['you']))
    return dict(oo=oo, mark=mark)


@concept('table', 'Common Table', 'Codex #1 · Fable #2 (Two Chairs)',
         'The two o\'s share one outline, like two people around one table: a small company of two.',
         'At 16 px a capsule with two holes reads as a nose or a pair of goggles.')
def _():
    def shape(x1, x2, cy, Ro, sw):
        ri = Ro - sw
        outer = (f'M{f(x1)} {f(cy - Ro)}H{f(x2)}A{f(Ro)} {f(Ro)} 0 0 1 {f(x2)} {f(cy + Ro)}H{f(x1)}'
                 f'A{f(Ro)} {f(Ro)} 0 0 1 {f(x1)} {f(cy - Ro)}Z')
        hole = lambda x: (f'M{f(x - ri)} {f(cy)}A{f(ri)} {f(ri)} 0 1 0 {f(x + ri)} {f(cy)}'
                          f'A{f(ri)} {f(ri)} 0 1 0 {f(x - ri)} {f(cy)}Z')
        return outer + hole(x1) + hole(x2)

    def oo(c1, c2, cy, p):
        return f'<path fill-rule="evenodd" fill="{p["claude"]}" d="{shape(c1, c2, cy, R, SW * 0.98)}"/>'

    def mark(p, small=False):
        return f'<path fill-rule="evenodd" fill="{p["claude"]}" d="{shape(29, 71, 50, 22, 10 if small else 8.5)}"/>'
    return dict(oo=oo, mark=mark)


@concept('hop', 'The Hop', 'Fable #3',
         'The second o has just hopped, the orb\'s "decided" gesture frozen in type, with an amber mark where it landed.',
         'At text sizes a raised o reads as a typo or a degree sign: "lo°p".')
def _():
    def oo(c1, c2, cy, p):
        return (plain_o(c1, cy, p['ink']) + ring(c2, cy - 150, R * 0.86, SW * 0.92, p['claude'])
                + f'<ellipse cx="{f(c2)}" cy="{f(cy + R - 30)}" rx="{f(SW * 0.95)}" ry="{f(SW * 0.36)}" fill="{p["you"]}"/>')

    def mark(p, small=False):
        sw = 13 if small else 11
        return (ring(50, 39, 27, sw, p['claude'])
                + f'<ellipse cx="50" cy="86" rx="{f(sw * 1.05)}" ry="{f(sw * 0.42)}" fill="{p["you"]}"/>')
    return dict(oo=oo, mark=mark)


@concept('thread', 'One Line', 'Opus #2 · Opus #10 · Fable #4 (The Thread)',
         'The "oo" drawn in one unbroken line that crosses itself: meet, work, meet again.',
         'Two loops joined by a cross is the infinity sign, and Meta already owns that.')
def _():
    def eight(c1x, c2x, cy, rc, sw, col):
        D = c2x - c1x
        b = math.degrees(math.acos(rc / (D / 2)))
        # tangent points, as clock angles. Toward c2 is 90 deg.
        t1a, t1b = 90 - b, 90 + b
        t2a, t2b = 270 - b, 270 + b
        p1a, p1b = P(t1a, rc, c1x, cy), P(t1b, rc, c1x, cy)
        p2a, p2b = P(t2a, rc, c2x, cy), P(t2b, rc, c2x, cy)
        d = (f'M{f(p1a[0])} {f(p1a[1])}L{f(p2a[0])} {f(p2a[1])}'
             f'A{f(rc)} {f(rc)} 0 1 0 {f(p2b[0])} {f(p2b[1])}'
             f'L{f(p1b[0])} {f(p1b[1])}A{f(rc)} {f(rc)} 0 1 1 {f(p1a[0])} {f(p1a[1])}Z')
        return f'<path d="{d}" fill="none" stroke="{col}" stroke-width="{f(sw)}" stroke-linejoin="round"/>'

    def oo(c1, c2, cy, p):
        return eight(c1, c2, cy, R - SW / 2, SW * 0.9, p['claude'])

    def mark(p, small=False):
        sw = 10 if small else 8.5
        return eight(27, 73, 50, 17, sw, p['claude'])
    return dict(oo=oo, mark=mark)


@concept('pointer', 'Right Here', 'Codex #3 · Opus #5 (Pointer o)',
         'Claude points at your work: the o opens at half past four and an amber pointer reaches in.',
         'A cursor is software furniture; it pulls the brand toward "app" and away from "people".')
def _():
    def oo(c1, c2, cy, p):
        rc = R - SW / 2
        return (plain_o(c1, cy, p['ink']) + arc(c2, cy, rc, 135 + 42, 135 - 42 + 360, SW, p['claude'])
                + cursor(c2 - 40, cy - 40, 300, p['you'], rot=-12, line=34))

    def mark(p, small=False):
        sw = 13 if small else 11
        rc = 36 - sw / 2 + 2
        return (arc(50, 50, rc, 135 + 44, 135 - 44 + 360, sw, p['claude'])
                + cursor(45, 44, 42 if small else 40, p['you'], rot=-12, line=4.5))
    return dict(oo=oo, mark=mark)


@concept('listening', 'Listening', 'Opus #7 (Ripple) · Fable #11 · Codex #7',
         'The second o is the orb seen from above, with the ring it makes when it turns to listen to you.',
         'Concentric circles are "live", "target" and every podcast app; at 16 px they merge into a blob.')
def _():
    def oo(c1, c2, cy, p):
        return (plain_o(c1, cy, p['ink']) + ring(c2, cy, R, SW * 0.5, p['claude'])
                + disc(c2, cy, R * 0.5, p['claude']))

    def mark(p, small=False):
        return (ring(50, 50, 38, 6 if small else 4.5, p['claude'], ' opacity="0.45"') + ring(50, 50, 29, 6 if small else 5, p['claude'])
                + disc(50, 50, 16, p['claude']))
    return dict(oo=oo, mark=mark)


@concept('tucked', 'Tucked In', 'Codex #11',
         'A small amber o sits inside the big one: you, in the loop, said as plainly as a drawing can.',
         'At small sizes it is an eye, or a bowling ball; the little ring needs room to read as a ring.')
def _():
    def oo(c1, c2, cy, p):
        ri = R - SW
        rs = R * 0.36
        return (plain_o(c1, cy, p['ink']) + ring(c2, cy, R, SW, p['claude'])
                + ring(c2, cy + ri - rs + 2, rs, SW * 0.62, p['you']))

    def mark(p, small=False):
        sw = 12 if small else 10
        ri = 40 - sw
        rs = 14
        return ring(50, 50, 40, sw, p['claude']) + ring(50, 50 + ri - rs + 0.5, rs, sw * 0.62, p['you'])
    return dict(oo=oo, mark=mark)


@concept('meeting', 'Next Meeting', 'Opus #11 (Calendar ring) · Codex #10',
         'The o is a clock face with one slot filled in amber: the meeting is booked, the rest of the hour is Claude\'s.',
         'Segmented rings are fitness and progress rings; this can read as "70% done".')
def _():
    def oo(c1, c2, cy, p):
        rc = R - SW / 2
        return (plain_o(c1, cy, p['ink']) + arc(c2, cy, rc, 84, 354, SW, p['claude'], cap='butt')
                + arc(c2, cy, rc, 6, 72, SW, p['you'], cap='butt'))

    def mark(p, small=False):
        sw = 14 if small else 12
        rc = 38 - sw / 2
        g = 7 if small else 6
        return (arc(50, 50, rc, 78 + g, 360 - g, sw, p['claude'], cap='butt') + arc(50, 50, rc, g, 78 - g, sw, p['you'], cap='butt'))
    return dict(oo=oo, mark=mark)


@concept('swatch', 'Swatch O', 'Codex #6',
         'The o is three swatches of what you\'ve collected, so the mark is a tiny moodboard.',
         'It looks like a chart, and three colours are hard to hold in one colour or at 16 px.')
def _():
    def oo(c1, c2, cy, p):
        rc = R - SW / 2
        return (plain_o(c1, cy, p['ink']) + arc(c2, cy, rc, 4, 118, SW, p['claude'], cap='butt')
                + arc(c2, cy, rc, 122, 238, SW, p['you'], cap='butt') + arc(c2, cy, rc, 242, 356, SW, p['ink'], cap='butt'))

    def mark(p, small=False):
        sw = 14 if small else 12
        rc = 38 - sw / 2
        return (arc(50, 50, rc, 5, 115, sw, p['claude'], cap='butt') + arc(50, 50, rc, 125, 235, sw, p['you'], cap='butt')
                + arc(50, 50, rc, 245, 355, sw, p['ink'], cap='butt'))
    return dict(oo=oo, mark=mark)


@concept('speech', 'Talk It Over', 'Opus #12 (Speech ring) · Fable #9',
         'The two o\'s are two round speech bubbles turned toward each other: a conversation, both ways.',
         'The product\'s whole argument is "not chat", and speech bubbles say chat.')
def _():
    def bubble(cx, cy, Ro, sw, col, side):
        a0, a1 = (200, 236) if side == 'l' else (124, 160)
        tip = P(232 if side == 'l' else 128, Ro * 1.28, cx, cy)
        q0, q1 = P(a0, Ro - sw * 0.5, cx, cy), P(a1, Ro - sw * 0.5, cx, cy)
        tail = f'<path d="M{f(q0[0])} {f(q0[1])}L{f(tip[0])} {f(tip[1])}L{f(q1[0])} {f(q1[1])}Z" fill="{col}" stroke="{col}" stroke-width="{f(sw * 0.3)}" stroke-linejoin="round"/>'
        return ring(cx, cy, Ro, sw, col) + tail

    def oo(c1, c2, cy, p):
        return bubble(c1, cy, R, SW, p['ink'], 'r') + bubble(c2, cy, R, SW, p['claude'], 'l')

    def mark(p, small=False):
        sw = 8.5 if small else 7
        return bubble(28, 46, 20, sw, p['ink'], 'r') + bubble(72, 46, 20, sw, p['claude'], 'l')
    return dict(oo=oo, mark=mark)


@concept('company', 'Good Company', 'Codex #12',
         'Two slightly different o\'s lean toward each other, like two people sharing a joke.',
         'Charming in the word, nothing on its own: as an icon it is two tilted rings.')
def _():
    def ell(cx, cy, rx, ry, sw, rot, col):
        return (f'<ellipse transform="rotate({rot} {f(cx)} {f(cy)})" cx="{f(cx)}" cy="{f(cy)}" rx="{f(rx - sw / 2)}" '
                f'ry="{f(ry - sw / 2)}" fill="none" stroke="{col}" stroke-width="{f(sw)}"/>')

    def oo(c1, c2, cy, p):
        return ell(c1 + 4, cy, R * 0.86, R * 1.03, SW, 13, p['ink']) + ell(c2 - 4, cy, R * 0.92, R * 1.0, SW, -13, p['claude'])

    def mark(p, small=False):
        sw = 9 if small else 7.5
        return ell(29, 50, 18, 23, sw, 14, p['ink']) + ell(71, 50, 19.5, 22, sw, -14, p['claude'])
    return dict(oo=oo, mark=mark)


@concept('circled', 'Circled', 'new: the orb\'s own loop · Opus #10 (Thread lasso)',
         'In a meeting the orb draws a loop around what it is talking about. The brand circles "oo" the same way, by hand, and leaves its amber dot.',
         'A pen circle can look like a correction mark or a scribble; it needs a confident, single stroke.')
def _():
    def oo(c1, c2, cy, p):
        mid = (c1 + c2) / 2
        d, end = pen_loop(mid, cy + 10, 640, 382, -2, 232, 412, 0.0, drift=72)
        return (plain_o(c1, cy, p['ink']) + plain_o(c2, cy, p['ink'])
                + f'<path d="{d}" fill="none" stroke="{p["claude"]}" stroke-width="{f(SW * 0.4)}" stroke-linecap="round"/>'
                + disc(end[0], end[1], SW * 0.5, p['you']))

    def mark(p, small=False):
        d, end = pen_loop(50, 53, 37, 34, -6, 238, 418, 0.0, drift=9)
        return (disc(50, 52, 15 if small else 13.5, p['claude'])
                + f'<path d="{d}" fill="none" stroke="{p["claude"]}" stroke-width="{8 if small else 6}" stroke-linecap="round"/>'
                + disc(end[0], end[1], 7 if small else 6, p['you']))
    return dict(oo=oo, mark=mark, pad=75)


@concept('seal', 'The Seal', 'Opus #9 · Fable (secondary mark)',
         'A round stamp, "in the loop · decided", that goes on decisions, receipts and stickers. A second mark, not the logo.',
         'Text on a circle is unreadable under 48 px, so it can never be the app icon.')
def _():
    def oo(c1, c2, cy, p):
        return plain_o(c1, cy, p['ink']) + plain_o(c2, cy, p['ink'])

    def mark(p, small=False):
        return seal(p, small)
    return dict(oo=oo, mark=mark, wordmark_is_plain=True)


def text_on_circle(text, cx, cy, rad, size, col, start=0, bottom=False):
    """Glyphs set round a circle (baseline on the circle, reading clockwise from `start`)."""
    s = size / 1000
    adv = [(G[ch]['adv'] if ch != ' ' else SPACE * 0.8) * s for ch in text]
    total = sum(adv)
    out = []
    if bottom:
        rad = rad + XH * s
    sign = -1 if bottom else 1
    a = start - sign * math.degrees(total / rad) / 2
    for ch, w in zip(text, adv):
        mid = a + sign * math.degrees(w / 2 / rad)
        if ch != ' ':
            x, y = P(mid, rad, cx, cy)
            rot = mid + 180 if bottom else mid
            out.append(f'<g transform="translate({f(x)} {f(y)}) rotate({f(rot)})">'
                       f'<path transform="translate({f(-w / 2)} 0) scale({s:.4f} {-s:.4f})" d="{G[ch]["d"]}" fill="{col}"/></g>')
        a += sign * math.degrees(w / rad)
    return ''.join(out)


def seal(p, small=False):
    out = ring(50, 50, 48, 2.2, p['claude'])
    out += text_on_circle('in the loop', 50, 50, 34.5, 13, p['claude'], start=0)
    out += text_on_circle('decided', 50, 50, 31.4, 13, p['claude'], start=180, bottom=True)
    for a in (90, 270):
        x, y = P(a, 38.8, 50, 50)
        out += disc(x, y, 1.6, p['you'])
    out += open_o(50, 50, 36, p['claude'], p['you'])
    return out


# ── Lay out the wordmark ─────────────────────────────────────────────────────────────────────

def wordmark(c, p, pad=80):
    base = 760
    x = pad
    parts = []
    for ch in 'in':
        parts.append(glyph(ch, x, base, p['ink'])); x += G[ch]['adv'] + TRACK
    x += SPACE
    for ch in 'the':
        parts.append(glyph(ch, x, base, p['ink'])); x += G[ch]['adv'] + TRACK
    x += SPACE
    parts.append(glyph('l', x, base, p['ink'])); x += G['l']['adv'] + TRACK + c.get('pad', 0)
    c1 = x + O_CX; x += O_ADV + TRACK
    c2 = x + O_CX; x += O_ADV + TRACK + c.get('pad', 0)
    parts.append(c['oo'](c1, c2, base - 250, p))
    parts.append(glyph('p', x, base, p['ink'])); x += G['p']['adv']
    w = x + pad
    h = base + 200 + pad + 20
    return w, h, ''.join(parts)


def svg(w, h, body, bg=None, vb=None):
    vb = vb or f'0 0 {f(w)} {f(h)}'
    b = f'<rect width="100%" height="100%" fill="{bg}"/>' if bg else ''
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}" width="{f(w)}" height="{f(h)}">{b}{body}</svg>\n'


def write(path, s):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, 'w').write(s)


if __name__ == '__main__':
    meta = []
    for cid, c in C.items():
        for p in (PAPER, DARK):
            w, h, body = wordmark(c, p)
            write(f'{OUT}/{cid}/word-{p["name"]}.svg', svg(w / 4, h / 4, body, p['bg'], vb=f'0 0 {f(w)} {f(h)}'))
            write(f'{OUT}/{cid}/word-{p["name"]}-clear.svg', svg(w / 4, h / 4, body, None, vb=f'0 0 {f(w)} {f(h)}'))
            write(f'{OUT}/{cid}/mark-{p["name"]}.svg', svg(100, 100, c['mark'](p), p['bg']))
            write(f'{OUT}/{cid}/mark-{p["name"]}-clear.svg', svg(100, 100, c['mark'](p)))
            write(f'{OUT}/{cid}/small-{p["name"]}.svg', svg(100, 100, c['mark'](p, True), p['bg']))
        meta.append({k: c[k] for k in ('id', 'name', 'sources', 'idea', 'risk')})
    json.dump(meta, open(f'{OUT}/concepts.json', 'w'), indent=1)
    print(len(meta), 'concepts ->', OUT)
