"""Usage: python3 brand/tools/openo.py   (from anywhere; paths are relative to the repo)

The one source of truth for In the Loop's identity, the Open O (ADR-060): a sage loop with a
clean break at half past one and an amber dot centred in the break, never touching the ring.
The geometry lives in gen.py (GAP_C, O_STROKE, O_DOT, O_CLEAR ...); this file draws everything
that uses it and writes it where it's used:

  brand/open-o/          wordmarks, marks, favicon, avatar, seal, every app icon
  mac/packaging/icon.svg the Mac app icon (then: npx tsx scripts/make-icon.ts)
  ios/Icon/*.svg         the iOS icons, light, dark, tinted (then: npx tsx scripts/make-ios-icon.ts)
  ios/Resources/Assets.xcassets/Wordmark.imageset   the wordmark, paper and dark
  web/assets/            the landing page's wordmark, mark, favicon and icon
  web/open-o.css         the landing page's open, working and closing keyframes
  src/app/shared/open-o-data.ts   the constants and the wordmark's outlines, for the apps
"""
import json, math, os, re, sys
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..'))
sys.argv = sys.argv[:1] + ['/dev/null']  # gen.py reads argv[1] as its own output; we don't use it
sys.path.insert(0, HERE)
import gen  # noqa: E402
from gen import (C, DARK, PAPER, GAP_C, O_STROKE, O_DOT, O_CLEAR, O_CLEAR_SMALL, O_CLEAR_CLOSED, O_WORD_DOT, O_WORD_CLEAR,  # noqa: E402
                 G, O_ADV, O_CX, R, SW, TRACK, SPACE, disc, f, open_o, open_o_geom, ring, seal, svg, wordmark)


def out(rel, s):
    p = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w') as fh:
        fh.write(s)
    print(rel)


def doc(body, defs='', size=1024, note=''):
    c = f'<!-- {note} -->' if note else ''
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">{c}'
            f'<defs>{defs}</defs>{body}</svg>\n')


NIGHT = '''<linearGradient id="night" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#24423a"/><stop offset="1" stop-color="#142420"/></linearGradient>'''
SAGE = '''<linearGradient id="sage" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8fd6c3"/><stop offset="1" stop-color="#4f9e8b"/></linearGradient>'''
SAGE_B = '''<linearGradient id="sage" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a6e3d3"/><stop offset="1" stop-color="#5fb39e"/></linearGradient>'''
GREY = '''<linearGradient id="grey" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d0d0d0"/><stop offset="1" stop-color="#8a8a8a"/></linearGradient>'''
AMBER = '''<radialGradient id="amber" cx="0.4" cy="0.35" r="0.7"><stop offset="0" stop-color="#ffd27a"/><stop offset="1" stop-color="#e0a422"/></radialGradient>'''
GLOW = '<filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="22"/></filter>'
MAC_SHADOW = '<filter id="shadow" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#000" flood-opacity="0.32"/></filter>'

ICON_D = 628  # the loop's outer diameter on the 1024 icon grid (61%)


def icon_art(arc_col, dot_col, glow=True, D=ICON_D, cx=512, cy=512):
    g = open_o_geom(D)
    x, y = gen.P(GAP_C, g['rc'], cx, cy)
    halo = (f'<circle cx="{f(x)}" cy="{f(y)}" r="{f(g["rd"] * 1.25)}" fill="#e0a422" opacity="0.45" filter="url(#glow)"/>'
            if glow else '')
    return halo + open_o(cx, cy, D, arc_col, dot_col)


def mac_icon(note):
    art = icon_art('url(#sage)', 'url(#amber)')
    return doc('<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#night)" filter="url(#shadow)"/>'
               '<rect x="100.5" y="100.5" width="823" height="823" rx="184.5" fill="none" stroke="#ffffff" stroke-opacity="0.08"/>'
               f'<g transform="translate(512 512) scale(0.8047) translate(-512 -512)">{art}</g>',
               NIGHT + SAGE + AMBER + GLOW + MAC_SHADOW, note=note)


def ios_icons():
    light = doc('<rect width="1024" height="1024" fill="url(#night)"/>' + icon_art('url(#sage)', 'url(#amber)'),
                NIGHT + SAGE + AMBER + GLOW,
                note='In the Loop for iOS, the Open O: full bleed (iOS rounds the corners). From brand/tools/openo.py; '
                     'render with npx tsx scripts/make-ios-icon.ts')
    dark = doc(icon_art('url(#sage)', 'url(#amber)'), SAGE_B + AMBER + GLOW,
               note="iOS dark appearance: no tile, iOS fills the background. From brand/tools/openo.py")
    tinted = doc(icon_art('url(#grey)', '#ffffff', glow=False), GREY,
                 note='iOS tinted appearance: greyscale, iOS tints it. From brand/tools/openo.py')
    return light, dark, tinted


def favicon():
    return doc('<rect width="64" height="64" rx="14" fill="#1b2e29"/>'
               + open_o(32, 32, 46, '#7cc6b3', '#f0b23a', clear=O_CLEAR_SMALL), size=64,
               note='favicon: the Open O on a night tile, so it reads in light and dark tabs')


def mark(p, clear=O_CLEAR, note=''):
    return doc(open_o(50, 50, 84, p['claude'], p['you'], clear=clear), size=100, note=note)


def wordmarks():
    W = {}
    c = C['open-o']
    for p in (PAPER, DARK):
        w, h, body = wordmark(c, p, pad=30)
        W[p['name']] = svg(w / 4, h / 4, body, None, vb=f'0 0 {f(w)} {f(h)}')
    mono = dict(PAPER, claude=PAPER['ink'], you=PAPER['ink'])
    w, h, body = wordmark(c, mono, pad=30)
    W['one-colour'] = svg(w / 4, h / 4, body, None, vb=f'0 0 {f(w)} {f(h)}')
    return W


def wordmark_data():
    """The wordmark's parts in font units (y down), for the apps to draw in their own colours:
    ink glyphs, the plain first o and the open second o."""
    base, pad = 760, 30
    x = pad
    glyphs = []
    for word in ('in', 'the'):
        for ch in word:
            glyphs.append(dict(d=G[ch]['d'], x=x)); x += G[ch]['adv'] + TRACK
        x += SPACE
    glyphs.append(dict(d=G['l']['d'], x=x)); x += G['l']['adv'] + TRACK
    c1 = x + O_CX; x += O_ADV + TRACK
    c2 = x + O_CX; x += O_ADV + TRACK
    glyphs.append(dict(d=G['p']['d'], x=x)); x += G['p']['adv']
    w = x + pad
    h = base + 200 + pad + 20
    return dict(w=round(w, 1), h=round(h, 1), base=base, glyphs=glyphs, o1=round(c1, 1), o2=round(c2, 1),
                cy=base - 250, outer=2 * R, stroke=SW)


def ts_data():
    wm = wordmark_data()
    short = lambda d: re.sub(r'-?\d+\.\d+', lambda m: f(float(m.group())), d)  # 0.1 of a font unit
    glyphs = ',\n'.join(f"    {{ x: {round(g['x'], 1)}, d: '{short(g['d'])}' }}" for g in wm['glyphs'])
    return f'''// Generated by brand/tools/openo.py. Don't edit by hand: change the geometry there and rerun it.

/**
 * The Open O (ADR-060): a loop with a clean break at half past one and the amber dot centred in
 * the break. Everything that draws the mark (the brand, the app icons, the spinner, the orb's loop)
 * uses these numbers, through `open-o.ts`.
 */
export const OPEN_O = {{
  /** The break's centre, in clock degrees (0 is twelve o'clock, clockwise): half past one. */
  theta: {GAP_C},
  /** The stroke, as a share of the loop's outer diameter. */
  stroke: {O_STROKE},
  /** The dot's diameter, as a multiple of the stroke. */
  dot: {O_DOT},
  /** Clear space between the dot and each end of the arc, as a multiple of the stroke. */
  clear: {O_CLEAR},
  /** The same at 16 to 32 px, where antialiasing eats a pixel of it. */
  clearSmall: {O_CLEAR_SMALL},
  /** The closed loop: the arc swept shut round the dot, still never touching it. */
  clearClosed: {O_CLEAR_CLOSED},
  /** In the wordmark the break is tighter round the same dot, so "loop" never reads as "locp". */
  wordDot: {O_WORD_DOT},
  wordClear: {O_WORD_CLEAR},
}} as const;

/**
 * The wordmark, "in the loop", in Figtree SemiBold units: the ink glyphs and the two o's. Each
 * glyph is a font outline (y up), drawn with `translate(x base) scale(1 -1)`; the o's are in the
 * page's own y-down units.
 */
export const WORDMARK = {{
  w: {wm['w']},
  h: {wm['h']},
  base: {wm['base']},
  /** The o's centres, their outer diameter and stroke (Figtree's own: 0.212 of the diameter). */
  o1: {wm['o1']},
  o2: {wm['o2']},
  cy: {wm['cy']},
  outer: {wm['outer']},
  stroke: {wm['stroke']},
  glyphs: [
{glyphs},
  ],
}} as const;
'''


def spring(t, k=210.0, c=17.0, m=1.0):
    """The app's one spring (ORB_SPRING in src/app/shared/orb-motion.ts): progress at t seconds."""
    w0 = math.sqrt(k / m)
    z = c / (2 * math.sqrt(k * m))
    wd = w0 * math.sqrt(1 - z * z)
    return 1 - math.exp(-z * w0 * t) * (math.cos(wd * t) + (z * w0 / wd) * math.sin(wd * t))


def web_css():
    """The landing page's Open O: the open, closed and working looks, and the hero's 7 s story:
    your call (open) -> decided (the dot settles, the arc sweeps shut on the app's spring, a hop)
    -> the next meeting (it opens again)."""
    D = 84
    go, gc = open_o_geom(D, clear=O_CLEAR), open_o_geom(D, clear=O_CLEAR_CLOSED)
    rc = go['rc']
    circ = 2 * math.pi * rc
    def dash(g):
        return f"{f(circ * (360 - 2 * g['half']) / 360)} {f(circ)}"
    def rot(g):
        return f"rotate({f(GAP_C + g['half'] - 90)}deg)"
    def mix(k):
        h = go['half'] + (gc['half'] - go['half']) * k
        g = dict(go, half=h)
        return dash(g), rot(g)
    x, y = gen.P(GAP_C, rc, 50, 50)
    T = 7.0  # the hero's loop, seconds
    pct = lambda s: f'{s / T * 100:.2f}'.rstrip('0').rstrip('.') + '%'
    # Close: from 2.2 s, sampled on the spring over 0.6 s.
    close = []
    for i in range(13):
        t = 0.6 * i / 12
        d, r = mix(spring(t))
        close.append(f'  {pct(2.2 + t)} {{\n    stroke-dasharray: {d};\n    transform: {r};\n  }}')
    # Open again for the next meeting, at 5.2 s, eased.
    d0, r0 = mix(0)
    d1, r1 = mix(1)
    arc_kf = (f'  0%,\n  {pct(2.2)} {{\n    stroke-dasharray: {d0};\n    transform: {r0};\n  }}\n'
              + '\n'.join(close[1:]) + '\n'
              + f'  {pct(5.2)} {{\n    stroke-dasharray: {d1};\n    transform: {r1};\n    animation-timing-function: cubic-bezier(0.3, 0.7, 0.2, 1);\n  }}\n'
              + f'  {pct(5.8)},\n  100% {{\n    stroke-dasharray: {d0};\n    transform: {r0};\n  }}')
    # The hop (the orb's hopFrames: crouch, up with a stretch, squash on landing, settle), 0.56 s
    # from 2.62 s, when the arc is nearly shut.
    # Half the clay's squash and stretch, as in the app: a ring squashed like clay looks rubbery.
    hop = [(0, 0, 1), (0.16, -2, 0.93), (0.42, 14, 1.06), (0.66, 0, 0.94), (0.82, 1.5, 1.025), (1, 0, 1)]
    hop_kf = f'  0%,\n  {pct(2.62)} {{\n    transform: none;\n  }}\n' + '\n'.join(
        f'  {pct(2.62 + 0.56 * o)} {{\n    transform: translateY({f(-dy)}px) scale({f(1 / a)}, {f(a)});\n  }}'
        for o, dy, a in hop[1:-1]) + f'\n  {pct(3.18)},\n  100% {{\n    transform: none;\n  }}'
    return f'''/* Generated by brand/tools/openo.py: the Open O on the landing page. Don't edit by hand. */
/* The arc is a circle (r {f(rc)}) whose dash leaves the break, turned so the break is centred at
   half past one. Open: {f(2 * go['half'])} degrees between the arc ends' centres. Closed: {f(2 * gc['half'])} degrees, the
   arc swept round the dot with {O_CLEAR_CLOSED} of a stroke to spare. The markup:
   <svg viewBox="0 0 100 100"><g class="oo-hop"><g class="oo-turn"><circle class="oo-arc" cx="50" cy="50" r="{f(rc)}"/>
   <circle class="oo-dot" cx="{f(x)}" cy="{f(y)}" r="{f(go['rd'])}"/></g></g></svg> */
.oo-arc {{
  fill: none;
  stroke-width: {f(go['sw'])};
  stroke-linecap: round;
  stroke-dasharray: {d0};
  transform: {r0};
  transform-origin: 50px 50px;
}}
.oo-closed .oo-arc {{
  stroke-dasharray: {d1};
  transform: {r1};
}}
.oo-dot {{
  transform-box: fill-box;
  transform-origin: center;
}}
.oo-turn {{
  transform-origin: 50px 50px;
}}
.oo-hop {{
  transform-origin: 50px 92px;
}}
@media (prefers-reduced-motion: no-preference) {{
  .oo-working .oo-turn {{
    animation: oo-turn 6s linear infinite;
  }}
  .oo-hero .oo-arc {{
    animation: oo-hero-arc 7s linear 1.2s both;
  }}
  .oo-hero .oo-dot {{
    animation: oo-hero-dot 7s ease 1.2s both;
  }}
  .oo-hero .oo-hop {{
    animation: oo-hero-hop 7s linear 1.2s both;
  }}
}}
@keyframes oo-turn {{
  to {{
    transform: rotate(360deg);
  }}
}}
@keyframes oo-hero-arc {{
{arc_kf}
}}
/* The dot settles into the break just before the arc closes round it. */
@keyframes oo-hero-dot {{
  0%,
  {pct(1.95)} {{
    transform: scale(1);
  }}
  {pct(2.1)} {{
    transform: scale(1.2);
  }}
  {pct(2.35)},
  100% {{
    transform: scale(1);
  }}
}}
@keyframes oo-hero-hop {{
{hop_kf}
}}
'''


def imageset(paper, dark):
    d = 'ios/Resources/Assets.xcassets/Wordmark.imageset'
    out(f'{d}/wordmark-paper.svg', paper)
    out(f'{d}/wordmark-dark.svg', dark)
    out(f'{d}/Contents.json', json.dumps({
        'images': [
            {'filename': 'wordmark-paper.svg', 'idiom': 'universal'},
            {'appearances': [{'appearance': 'luminosity', 'value': 'dark'}], 'filename': 'wordmark-dark.svg', 'idiom': 'universal'},
        ],
        'info': {'author': 'xcode', 'version': 1},
        'properties': {'preserves-vector-representation': True, 'template-rendering-intent': 'original'},
    }, indent=2) + '\n')


def main():
    B = 'brand/open-o'
    light, dark, tinted = ios_icons()
    W = wordmarks()
    files = {
        f'{B}/mark.svg': mark(PAPER, note='the mark, on paper'),
        f'{B}/mark-dark.svg': mark(DARK, note='the mark, on dark'),
        f'{B}/mark-one-colour.svg': mark(dict(PAPER, claude=PAPER['ink'], you=PAPER['ink']), note='one colour'),
        f'{B}/mark-small.svg': mark(PAPER, clear=O_CLEAR_SMALL, note='the mark at 16 to 32 px: a little more clear space'),
        f'{B}/mark-closed.svg': mark(PAPER, clear=O_CLEAR_CLOSED, note='closed: a decision; the arc swept shut round the dot'),
        f'{B}/favicon.svg': favicon(),
        f'{B}/avatar.svg': doc('<rect width="1024" height="1024" fill="url(#night)"/>' + icon_art('url(#sage)', 'url(#amber)', D=600),
                               NIGHT + SAGE + AMBER + GLOW, note='social avatar: safe inside a circle crop'),
        f'{B}/app-icon-ios.svg': light,
        f'{B}/app-icon-ios-dark.svg': dark,
        f'{B}/app-icon-ios-tinted.svg': tinted,
        f'{B}/app-icon-mac.svg': mac_icon('macOS icon: 824 px tile on the 1024 grid'),
        f'{B}/seal.svg': doc(seal(PAPER), size=100, note='the seal: a second mark for decisions, receipts and stickers'),
        f'{B}/wordmark-paper.svg': W['paper'],
        f'{B}/wordmark-dark.svg': W['dark'],
        f'{B}/wordmark-one-colour.svg': W['one-colour'],
        'mac/packaging/icon.svg': mac_icon("In the Loop's Mac icon, the Open O (ADR-060): a sage loop with a break at half "
                                           'past one and the amber dot in it. macOS grid: an 824 px tile centred on 1024. From '
                                           'brand/tools/openo.py; render with npx tsx scripts/make-icon.ts'),
        'ios/Icon/icon.svg': light,
        'ios/Icon/icon-dark.svg': dark,
        'ios/Icon/icon-tinted.svg': tinted,
        'web/assets/wordmark-paper.svg': W['paper'],
        'web/assets/wordmark-dark.svg': W['dark'],
        'web/assets/mark-dark.svg': mark(DARK, note='the mark, on dark'),
        'web/assets/favicon.svg': favicon(),
        'web/assets/app-icon-ios.svg': light,
        'web/open-o.css': web_css(),
        'src/app/shared/open-o-data.ts': ts_data(),
    }
    for k, v in files.items():
        out(k, v)
    imageset(W['paper'], W['dark'])
    for D, name in ((84, 'mark (100 box)'), (2 * R, 'wordmark o'), (ICON_D, 'app icon')):
        word = D == 2 * R
        q = O_WORD_CLEAR if word else O_CLEAR
        g = open_o_geom(D, sw=SW if word else None, clear=q, dot=O_WORD_DOT if word else None)
        print(f'{name}: stroke {g["sw"]:.1f} ({g["sw"] / D:.3f} of D), dot r {g["rd"]:.1f}, '
              f'break {2 * g["half"]:.1f} deg between arc-end centres, clear {q * g["sw"]:.1f}')
    for q, name in ((O_CLEAR_SMALL, 'small'), (O_CLEAR_CLOSED, 'closed')):
        print(f'{name}: break {2 * open_o_geom(84, clear=q)["half"]:.1f} deg')


if __name__ == '__main__':
    main()
