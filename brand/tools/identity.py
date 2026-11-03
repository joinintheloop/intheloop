"""Usage: python3 identity.py   (writes into brand/handoff and brand/circled)

The two identities the owner didn't pick (B and C), kept for the record. The chosen one, the Open O,
is drawn by openo.py. The three developed identities: wordmarks, marks, app icons (iOS light / dark / tinted, macOS),
favicon, social avatar and the seal. Writes plain SVG into <out>/<identity>/."""
import os, sys
sys.argv = sys.argv[:1] + ['/dev/null']  # gen.py reads argv[1] as its own output; we don't use it
import gen
from gen import C, PAPER, DARK, P, arc, ring, disc, pen_loop, f, svg, wordmark, seal, GAP_C

OUT = os.environ.get('OUT', os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))

DEFS_CLAY = '''<radialGradient id="clay" cx="0.32" cy="0.25" r="0.8"><stop offset="0" stop-color="#b5d8c4"/>
<stop offset="0.42" stop-color="#80b49a"/><stop offset="1" stop-color="#3f7563"/></radialGradient>
<filter id="blur8" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="8"/></filter>'''
DEFS_NIGHT = '''<linearGradient id="night" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#24423a"/>
<stop offset="1" stop-color="#142420"/></linearGradient>
<linearGradient id="sage" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8fd6c3"/><stop offset="1" stop-color="#4f9e8b"/></linearGradient>
<linearGradient id="sageb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a6e3d3"/><stop offset="1" stop-color="#5fb39e"/></linearGradient>
<linearGradient id="grey" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b4b4b4"/><stop offset="1" stop-color="#7a7a7a"/></linearGradient>
<radialGradient id="amber" cx="0.4" cy="0.35" r="0.7"><stop offset="0" stop-color="#ffd27a"/><stop offset="1" stop-color="#e0a422"/></radialGradient>
<filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="16"/></filter>'''
DEFS_ROOM = '''<linearGradient id="room" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f8faf7"/>
<stop offset="1" stop-color="#e6ece5"/></linearGradient>
<radialGradient id="pine" cx="0.35" cy="0.3" r="0.8"><stop offset="0" stop-color="#3d8676"/><stop offset="1" stop-color="#25594e"/></radialGradient>'''
MAC_SHADOW = '<filter id="shadow" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#000" flood-opacity="0.3"/></filter>'


def doc(body, defs='', size=1024, note=''):
    c = f'<!-- {note} -->' if note else ''
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">{c}'
            f'<defs>{defs}</defs>{body}</svg>\n')


def mac(tile, art, defs):
    """macOS grid: an 824 px rounded square centred on 1024, with room for the shadow; the art
    keeps the iOS proportions (scaled by 824/1024)."""
    fill = tile.split('fill="')[1].split('"')[0]
    return doc(f'<rect x="100" y="100" width="824" height="824" rx="185" fill="{fill}" filter="url(#shadow)"/>'
               f'<rect x="100.5" y="100.5" width="823" height="823" rx="184.5" fill="none" stroke="#000" stroke-opacity="0.06"/>'
               f'<g transform="translate(512 512) scale(0.8047) translate(-512 -512)">{art}</g>', defs + MAC_SHADOW,
               note='macOS icon: 824 px tile on the 1024 grid')


# ── Handoff ───────────────────────────────────────────────────────────────────────────────────
def handoff_art(ring_col, disc_col, r=172, sw=62, gap=56, cy=512):
    c1 = 512 - r - gap / 2
    c2 = 512 + r + gap / 2
    return ring(c1, cy, r, sw, ring_col) + disc(c2, cy, r, disc_col)


def handoff():
    d = f'{OUT}/handoff'
    os.makedirs(d, exist_ok=True)
    tile = '<rect width="1024" height="1024" fill="url(#room)"/>'
    art = handoff_art('#17201d', 'url(#pine)')
    W = {}
    W['app-icon-ios.svg'] = doc(tile + art, DEFS_ROOM, note='Handoff: iOS 1024, a light tile')
    W['app-icon-ios-dark.svg'] = doc(handoff_art('#eef2ee', '#67b8a4'), DEFS_ROOM, note='iOS dark: no tile')
    W['app-icon-ios-tinted.svg'] = doc(handoff_art('#8c8c8c', '#ffffff'), DEFS_ROOM, note='iOS tinted')
    W['app-icon-mac.svg'] = mac(tile, art, DEFS_ROOM)
    W['favicon.svg'] = doc('<rect width="64" height="64" rx="14" fill="#f3f5f2"/>' +
                           ring(19, 32, 12.5, 4.6, '#17201d') + disc(45, 32, 12.5, '#2f6f62'), size=64, note='favicon')
    W['avatar.svg'] = doc('<rect width="1024" height="1024" fill="url(#room)"/>' + handoff_art('#17201d', 'url(#pine)', r=150, sw=56, gap=48),
                          DEFS_ROOM, note='social avatar')
    W['mark.svg'] = doc(ring(27, 50, 21.5, 7, '#17201d') + disc(73, 50, 21.5, '#2f6f62'), size=100, note='the mark, on paper')
    W['mark-dark.svg'] = doc(ring(27, 50, 21.5, 7, '#eef2ee') + disc(73, 50, 21.5, '#67b8a4'), size=100, note='the mark, on dark')
    W['mark-one-colour.svg'] = doc(ring(27, 50, 21.5, 7, '#17201d') + disc(73, 50, 21.5, '#17201d'), size=100, note='one colour')
    for k, v in W.items():
        open(f'{d}/{k}', 'w').write(v)


# ── Circled ───────────────────────────────────────────────────────────────────────────────────
def orb(cx, cy, r, flat=None):
    if flat:
        return disc(cx, cy, r, flat)
    hl = (f'<ellipse cx="{f(cx - r * 0.3)}" cy="{f(cy - r * 0.48)}" rx="{f(r * 0.34)}" ry="{f(r * 0.19)}" '
          f'transform="rotate(-22 {f(cx - r * 0.3)} {f(cy - r * 0.48)})" fill="#fff" opacity="0.42" filter="url(#blur8)"/>')
    return (f'<ellipse cx="{f(cx)}" cy="{f(cy + r * 0.92)}" rx="{f(r * 0.8)}" ry="{f(r * 0.14)}" fill="#000" opacity="0.28" filter="url(#blur8)"/>'
            + disc(cx, cy, r, 'url(#clay)') + hl)


def circled_art(loop_col, dot_col, orb_flat=None, s=1.0, sw=34):
    d, end = pen_loop(512, 530, 340 * s, 312 * s, -6, 238, 418, 0.0, drift=80 * s)
    return (orb(512, 548, 150 * s, orb_flat)
            + f'<path d="{d}" fill="none" stroke="{loop_col}" stroke-width="{f(sw)}" stroke-linecap="round"/>'
            + disc(end[0], end[1], 44 * s, dot_col))


def circled():
    d = f'{OUT}/circled'
    os.makedirs(d, exist_ok=True)
    tile = '<rect width="1024" height="1024" fill="url(#night)"/>'
    art = circled_art('url(#sage)', 'url(#amber)')
    defs = DEFS_NIGHT + DEFS_CLAY
    W = {}
    W['app-icon-ios.svg'] = doc(tile + art, defs, note='Circled: iOS 1024. The clay orb, circled the way it circles your work')
    W['app-icon-ios-dark.svg'] = doc(circled_art('url(#sageb)', 'url(#amber)'), defs, note='iOS dark: no tile')
    W['app-icon-ios-tinted.svg'] = doc(circled_art('url(#grey)', '#ffffff', orb_flat='#d0d0d0'), defs, note='iOS tinted')
    W['app-icon-mac.svg'] = mac(tile, art, defs)
    dd, end = pen_loop(32, 33, 23, 21, -6, 238, 418, 0.0, drift=5)
    W['favicon.svg'] = doc('<rect width="64" height="64" rx="14" fill="#1b2e29"/>' + disc(32, 35, 10, '#80b49a')
                           + f'<path d="{dd}" fill="none" stroke="#7cc6b3" stroke-width="4.6" stroke-linecap="round"/>'
                           + disc(end[0], end[1], 4.6, '#f0b23a'), size=64, note='favicon')
    W['avatar.svg'] = doc('<rect width="1024" height="1024" fill="url(#night)"/>' + circled_art('url(#sage)', 'url(#amber)', s=0.92, sw=36), defs, note='social avatar')
    W['mark.svg'] = doc(C['circled']['mark'](PAPER), size=100, note='the mark, on paper')
    W['mark-dark.svg'] = doc(C['circled']['mark'](DARK), size=100, note='the mark, on dark')
    W['mark-one-colour.svg'] = doc(C['circled']['mark'](dict(PAPER, claude='#17201d', you='#17201d')), size=100, note='one colour')
    for k, v in W.items():
        open(f'{d}/{k}', 'w').write(v)


def wordmarks():
    for cid in ('handoff', 'circled'):
        c = C[cid]
        for p in (PAPER, DARK):
            w, h, body = wordmark(c, p, pad=30)
            open(f'{OUT}/{cid}/wordmark-{p["name"]}.svg', 'w').write(svg(w / 4, h / 4, body, None, vb=f'0 0 {f(w)} {f(h)}'))
        # one-colour (ink) for stamps, embroidery and fax
        mono = dict(PAPER, claude=PAPER['ink'], you=PAPER['ink'])
        w, h, body = wordmark(c, mono, pad=30)
        open(f'{OUT}/{cid}/wordmark-one-colour.svg', 'w').write(svg(w / 4, h / 4, body, None, vb=f'0 0 {f(w)} {f(h)}'))


handoff(); circled(); wordmarks()
print('ok', OUT)
