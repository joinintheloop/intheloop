# Makes the iPhone demo's moodboards: python3 scripts/ios-mood-demo.py ios/Fixtures/demo (ADR-067, track A).
import base64, json, os, shutil, subprocess, sys, tempfile
out = sys.argv[1]  # ios/Fixtures/demo
pics = os.path.join(out, 'mood'); os.makedirs(pics, exist_ok=True)
tmp = tempfile.mkdtemp()

def glow(w, h, bg, light, dark):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}"><defs><radialGradient id="g" cx="50%" cy="38%" r="70%"><stop offset="0" stop-color="{light}"/><stop offset="1" stop-color="{dark}"/></radialGradient></defs>
<rect width="{w}" height="{h}" fill="{bg}"/><rect x="70" y="90" width="{w-140}" height="{int(h*0.58)}" fill="url(#g)"/>
<rect x="70" y="{90+int(h*0.29)-4}" width="{w-140}" height="8" fill="#1e140a" fill-opacity="0.55"/><rect x="{w//2-4}" y="90" width="8" height="{int(h*0.58)}" fill="#1e140a" fill-opacity="0.55"/></svg>'''

SVG = {
 'window': glow(600, 800, '#2b1d12', '#ffd38a', '#a3561d'),
 'sea': glow(600, 400, '#112233', '#9fd3e6', '#2f6f8f'),
 'loaf': '''<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450"><defs><radialGradient id="g" cx="50%" cy="45%" r="55%"><stop offset="0" stop-color="#d79a4e"/><stop offset="1" stop-color="#7a4a20"/></radialGradient></defs>
<rect width="600" height="450" fill="#efe6d6"/><ellipse cx="300" cy="240" rx="210" ry="130" fill="url(#g)"/>
<path d="M180 190 Q220 230 250 290 M260 190 Q300 230 330 290 M340 190 Q380 230 410 290" stroke="#f3d6a6" stroke-width="6" fill="none"/></svg>''',
 'tiles': '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800">' + ''.join(
     f'<rect x="{x*100}" y="{y*100}" width="100" height="100" fill="{"#2f4f4a" if (x+y)%2 else "#e9e1cf"}"/>' for y in range(8) for x in range(6)) + '</svg>',
 'linen': '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="700"><rect width="600" height="700" fill="#d9cbb3"/>' + ''.join(
     f'<rect y="{i}" width="600" height="2" fill="{"#ffffff" if i%8 else "#50381e"}" fill-opacity="0.08"/>' for i in range(0,700,4)) +
     '<text x="150" y="370" font-family="Georgia" font-style="italic" font-size="84" fill="#3b2a1e">Crumb</text></svg>',
 'cups': '''<svg xmlns="http://www.w3.org/2000/svg" width="600" height="640"><rect width="600" height="640" fill="#e8dfd0"/><rect y="430" width="600" height="210" fill="#cdbfa8"/>
<rect x="70" y="270" width="130" height="170" rx="26" fill="#b65c3a"/><rect x="235" y="230" width="130" height="210" rx="26" fill="#f4efe6"/><rect x="400" y="290" width="130" height="150" rx="26" fill="#2f4f4a"/>
<ellipse cx="135" cy="272" rx="65" ry="12" fill="#8e4026"/><ellipse cx="300" cy="232" rx="65" ry="12" fill="#ddd3c3"/><ellipse cx="465" cy="292" rx="65" ry="12" fill="#22393a"/></svg>''',
 'type': '''<svg xmlns="http://www.w3.org/2000/svg" width="600" height="520"><rect width="600" height="520" fill="#f6efe6"/>
<text x="60" y="300" font-family="Georgia" font-size="260" fill="#3b2a1e">Aa</text><text x="64" y="400" font-family="Georgia" font-size="30" fill="#7a5c45">Soft serif, warm and plain</text>
<rect x="64" y="430" width="120" height="10" rx="5" fill="#e0a422"/></svg>''',
 'azulejo': '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#f4f1ea"/>' + ''.join(
     f'<g transform="translate({x*150+75},{y*150+75})"><circle r="52" fill="none" stroke="#1f4e8c" stroke-width="10"/><rect x="-22" y="-22" width="44" height="44" transform="rotate(45)" fill="#1f4e8c"/><circle r="9" fill="#e0a422"/></g><rect x="{x*150}" y="{y*150}" width="150" height="150" fill="none" stroke="#c9c2b3" stroke-width="2"/>'
     for y in range(4) for x in range(4)) + '</svg>',
 'market': '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="750"><rect width="600" height="750" fill="#241a14"/>' + ''.join(
     f'<rect x="{i*60}" y="0" width="60" height="190" fill="{"#a34a24" if i%2 else "#f3ece2"}"/>' for i in range(10)) +
     '<path d="M0 190 Q30 230 60 190 Q90 230 120 190 Q150 230 180 190 Q210 230 240 190 Q270 230 300 190 Q330 230 360 190 Q390 230 420 190 Q450 230 480 190 Q510 230 540 190 Q570 230 600 190 Z" fill="#a34a24"/>' +
     ''.join(f'<circle cx="{40+i*58}" cy="{300+ (i%3)*14}" r="9" fill="#ffd38a"/><circle cx="{40+i*58}" cy="{300+(i%3)*14}" r="22" fill="#ffd38a" fill-opacity="0.18"/>' for i in range(10)) +
     '<rect x="60" y="430" width="480" height="240" rx="10" fill="#3a2a1f"/><rect x="90" y="470" width="190" height="160" rx="8" fill="#d79a4e"/><rect x="320" y="470" width="190" height="160" rx="8" fill="#efe6d6"/></svg>',
 'table': '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="480"><rect width="600" height="480" fill="#1d1a16"/><rect y="300" width="600" height="180" fill="#f1ebe0"/>' +
     ''.join(f'<circle cx="{60+i*80}" cy="{70+(i%2)*20}" r="7" fill="#ffd38a"/><circle cx="{60+i*80}" cy="{70+(i%2)*20}" r="26" fill="#ffd38a" fill-opacity="0.15"/>' for i in range(7)) +
     ''.join(f'<rect x="{80+i*110}" y="250" width="14" height="60" fill="#e9e1cf"/><circle cx="{87+i*110}" cy="246" r="8" fill="#ffc861"/>' for i in range(5)) + '</svg>',

 # Link previews (ADR-068): the pictures pages give for sharing, mostly 1.91:1, and one icon.
 'shop': '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><defs><radialGradient id="g" cx="50%" cy="45%" r="60%"><stop offset="0" stop-color="#ffd38a"/><stop offset="1" stop-color="#a3561d"/></radialGradient></defs>'
     '<rect width="1200" height="630" fill="#efe6d6"/><rect width="1200" height="120" fill="#2f4f4a"/>' +
     ''.join(f'<path d="M{i*100} 120 h100 v70 q-50 40 -100 0 z" fill="{"#2f4f4a" if i%2 else "#f3ece2"}"/>' for i in range(12)) +
     '<rect x="250" y="250" width="700" height="300" fill="url(#g)"/><rect x="250" y="395" width="700" height="8" fill="#3b2a1e"/><rect x="596" y="250" width="8" height="300" fill="#3b2a1e"/>' +
     ''.join(f'<ellipse cx="{x}" cy="375" rx="52" ry="26" fill="#d79a4e"/>' for x in (330, 470, 720, 860)) + '</svg>',
 'film': '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#2a1d14"/><stop offset="1" stop-color="#5c3a1f"/></linearGradient></defs>'
     '<rect width="1280" height="720" fill="url(#g)"/><ellipse cx="640" cy="430" rx="300" ry="150" fill="#c99b6a"/>'
     '<ellipse cx="420" cy="330" rx="120" ry="70" transform="rotate(28 420 330)" fill="#e8c9a0"/><ellipse cx="860" cy="320" rx="120" ry="70" transform="rotate(-28 860 320)" fill="#e8c9a0"/></svg>',
 'prices': '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#f4f1ea"/><ellipse cx="420" cy="360" rx="260" ry="150" fill="#d79a4e"/>'
     '<rect x="700" y="170" width="330" height="200" fill="#fffdf9" stroke="#17201d" stroke-width="4"/><text x="760" y="305" font-family="Georgia" font-weight="bold" font-size="96" fill="#17201d">$14</text></svg>',
 'bag': '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="#e9e4da"/><path d="M230 220 H570 L610 700 H190 Z" fill="#d9cbb3"/>' +
     ''.join(f'<rect x="190" y="{i}" width="420" height="2" fill="#50381e" fill-opacity="0.08"/>' for i in range(220, 700, 6)) +
     '<path d="M330 220 Q400 90 470 220" stroke="#8a6a44" stroke-width="8" fill="none"/></svg>',
 'essay': '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#1f4a41"/>'
     '<text x="90" y="260" font-family="Georgia" font-style="italic" font-size="84" fill="#f3f7f4">Why small</text><text x="90" y="360" font-family="Georgia" font-style="italic" font-size="84" fill="#f3f7f4">bakeries win</text>'
     '<rect x="94" y="420" width="140" height="10" fill="#e0a422"/></svg>',
 'badge': '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><rect width="180" height="180" fill="#2f6f62"/>'
     '<path d="M90 38c-22 0-38 16-38 37 0 28 38 67 38 67s38-39 38-67c0-21-16-37-38-37z" fill="#fffdf9"/><circle cx="90" cy="76" r="13" fill="#2f6f62"/></svg>',
 'lanterns': '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#241a14"/>'
     '<path d="M0 120 Q600 260 1200 110" stroke="#5c4632" stroke-width="4" fill="none"/>' +
     ''.join(f'<g transform="translate({90+i*170},{150+int(60*(1-((i-3)/3.4)**2))})"><circle r="60" fill="#ffd38a" fill-opacity="0.18"/><ellipse rx="44" ry="52" fill="#f6e7c8"/><ellipse rx="44" ry="52" fill="#ffc861" fill-opacity="0.35"/></g>' for i in range(7)) + '</svg>',
}

def jpg(name, width, q):
    svg = os.path.join(tmp, name + '.svg'); open(svg, 'w').write(SVG[name])
    dst = os.path.join(tmp, f'{name}-{width}.jpg')
    js = "require('sharp')(process.argv[1]).resize({width: +process.argv[3]}).jpeg({quality: +process.argv[4], mozjpeg: true}).toFile(process.argv[2]).catch(e => { console.error(e); process.exit(1) })"
    subprocess.run(['node', '-e', js, svg, dst, str(width), str(q)], check=True, cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    return dst

def thumb(name, width=240):
    return 'data:image/jpeg;base64,' + base64.b64encode(open(jpg(name, width, 70), 'rb').read()).decode()

PIN_PIC = {}
def full(pin_id, name):
    PIN_PIC[pin_id] = name
    subprocess.run(['cp', jpg(name, 900, 80), os.path.join(pics, pin_id + '.jpg')], check=True)

def ago(m):  # minutes before the fixtures' moment (2026-10-30T17:00Z, hello.json)
    import datetime
    t = datetime.datetime(2026, 10, 30, 17, 0) - datetime.timedelta(minutes=m)
    return t.strftime('%Y-%m-%dT%H:%M:%S.000Z')

def img(pid, name, title=None, why=None, by='you', m=10, filed=None, inh=None):
    full(pid, name)
    p = {'id': pid, 'kind': 'image', 'addedBy': by, 'addedAt': ago(m), 'picture': True, 'thumb': thumb(name)}
    if title: p['title'] = title
    if why: p['why'] = why
    if filed: p['filed'] = filed
    if inh: p['inheritedFrom'] = inh
    return p

def pin(pid, kind, m=10, by='you', **kw):
    p = {'id': pid, 'kind': kind, 'addedBy': by, 'addedAt': ago(m)}
    p.update(kw); return p

SIZE = {'lanterns': (1200, 630), 'shop': (1200, 630), 'film': (1280, 720), 'prices': (1200, 630), 'bag': (800, 800), 'essay': (1200, 630), 'badge': (180, 180)}
def link(pid, m, url, kind, title, pic=None, site=None, description=None, **kw):
    """A link pin; with `pic`, its page's preview picture (ADR-068)."""
    p = pin(pid, 'link', m, url=url, linkKind=kind, title=title, **kw)
    if pic:
        full(pid, pic)
        w, h = SIZE[pic]
        p.update(picture=True, thumb=thumb(pic, min(240, w)), preview={k: v for k, v in (('site', site), ('description', description), ('w', w), ('h', h)) if v})
    return p

CRUMB = {'key': 'crumb', 'title': 'Crumb and Co website'}
crumb = [
 img('c-window', 'window', 'Bakery window at dusk', 'The light I want on the home page', 'phone', 4,
     filed={'by': 'claude', 'reason': 'it matches the warm bakery colors you pinned', 'at': ago(3)}),
 pin('c-note1', 'note', 8, text='Opening hours must be the first thing on a phone.'),
 pin('c-crust', 'color', 12, by='claude', color='#a34a24', title='Crust'),
 img('c-loaf', 'loaf', 'Country loaf', 'Real bread, never stock', 'you', 20),
 pin('c-quote', 'quote', 26, text='Bread is the warmest, kindest of words.', why='For the about page'),
 img('c-tiles', 'tiles', 'The old shop floor', 'Green and cream, like the tiles', 'you', 34),
 pin('c-flour', 'color', 40, color='#f6efe3', title='Flour'),
 link('c-tartine', 46, 'https://tartinebakery.com', 'page', 'Tartine', 'shop', 'Tartine', 'Bread, pastries and coffee in the Mission since 2002.', why='All that white space'),
 img('c-sea', 'sea', 'Harbour at 6am', 'That early-morning blue for the menu', 'phone', 55),
 link('c-video', 70, 'https://www.youtube.com/watch?v=crumb-shaping', 'video', 'Shaping a country loaf, slowly', 'film', 'YouTube', why='The pace I want for the hero video'),
 img('c-linen', 'linen', 'Linen and hand lettering', None, 'you', 80),
 link('c-article', 95, 'https://breadletters.substack.com/p/why-small-bakeries-win', 'article', 'Why small bakeries win on Saturdays', 'essay', 'Bread Letters', by='phone'),
 pin('c-green', 'color', 110, color='#2f4f4a', title='Shop green'),
 link('c-product', 130, 'https://www.etsy.com/listing/1234/linen-bread-bag', 'product', 'Linen bread bag, natural', 'bag', 'Etsy'),
 link('c-place', 150, 'https://maps.apple.com/?q=Alberta+Street', 'place', 'The corner on Alberta Street', 'badge', why='Where the pop-up goes'),
 link('c-news', 170, 'https://www.nytimes.com/2026/09/30/dining/sourdough-prices.html', 'news', 'What a loaf of sourdough costs now', 'prices', 'The New York Times', by='phone'),
 pin('c-menu', 'file', 190, name='Menu, autumn.pdf', title='The autumn menu'),
]
account = [
 img('a-type', 'type', 'Soft serifs', 'Warm, plain type for everything I make', 'you', 30),
 pin('a-quote', 'quote', 60, text='Make it simple, but significant.', why='Don Draper, oddly'),
 img('a-azulejo', 'azulejo', 'Tiles in Lisbon', 'Pattern, but calm', 'phone', 90),
 pin('a-ochre', 'color', 120, color='#e0a422', title='Ochre'),
 pin('a-fonts', 'link', 150, url='https://fonts.google.com/specimen/Fraunces', linkKind='page', title='Fraunces on Google Fonts'),
 img('a-cups', 'cups', 'Ceramic cups', 'Earthy, three colours, no more', 'you', 200),
 pin('a-note', 'note', 260, text='Nothing glossy. Nothing that looks like a template.'),
 pin('a-pine', 'color', 300, color='#2f6f62', title='Pine'),
]
launch = [
 link('l-lanterns', 26, 'https://www.etsy.com/listing/88/paper-lanterns-warm-white', 'product', 'Paper lanterns, warm white', 'lanterns', 'Etsy', why='Strung across the shopfront', by='phone',
     filed={'by': 'you', 'at': ago(25)}),
 img('l-market', 'market', 'A night market stall', 'This, outside the shop', 'phone', 28),
 pin('l-note', 'note', 30, text='Free bread for the first fifty people. Music, but quiet.'),
 img('l-table', 'table', 'Long table under lights', None, 'phone', 40),
]
wedding = [
 img('w-table', 'table', 'Long table under lights', 'Dinner like this', 'phone', 15,
     filed={'by': 'claude', 'reason': 'it’s a table setting, and the wedding is the only event with dinner', 'at': ago(14)}),
 img('w-cups', 'cups', 'Cups for the toast', None, 'you', 90),
 pin('w-quote', 'quote', 120, text='Whatever our souls are made of, his and mine are the same.'),
 pin('w-sage', 'color', 200, color='#9bb7a4', title='Sage'),
]

summary_crumb = {'oneLine': 'Warm, hand-made and unhurried: a neighbourhood bakery at first light.',
 'style': 'Soft serif headings, plenty of cream space, real photos of real bread with warm low light. Simple layouts, nothing glossy.',
 'palette': ['#a34a24', '#f6efe3', '#2f4f4a', '#d79a4e'], 'references': 'Tartine’s white space; the old shop’s green and cream tiles.',
 'avoid': 'Stock photos, clip art, cold blues and anything that feels like a chain.', 'at': ago(45), 'due': True}
summary_account = {'oneLine': 'Calm, earthy and made by hand, with one warm accent.',
 'style': 'Soft serifs, generous margins, natural materials.', 'palette': ['#e0a422', '#2f6f62', '#f6efe6', '#3b2a1e'],
 'references': 'Lisbon tiles, studio ceramics, Fraunces.', 'avoid': 'Gloss, gradients, anything that looks like a template.', 'at': ago(240), 'due': False}

ACCOUNT = {'key': None, 'title': 'Everything you like'}
def board(key, title, level, pins, summary=None, words=(), inherits=(), above=None, rev=12):
    data = {'key': key, 'title': title, 'level': level, 'pins': pins, 'words': list(words), 'inherits': list(inherits)}
    if summary: data['summary'] = summary
    if above is not None: data['fromAbove'] = above
    env = {'v': 2, 'id': f'fx-demo-board-{key or "account"}', 'ts': 1793379600000, 'from': 'mac',
           'body': {'kind': 'snapshot', 'name': 'board', 'rev': rev, 'board': key, 'data': data}}
    json.dump(env, open(os.path.join(out, f'board-{key or "account"}.json'), 'w'), ensure_ascii=False, indent=1)

board('crumb', 'Crumb and Co website', 'loop', crumb, summary_crumb,
      words=[{'label': 'Notes Claude keeps', 'lines': ['Preorders close at 8pm the day before', 'The emblem is a hand-drawn wheat sheaf']}],
      inherits=[{'key': None, 'title': 'Everything you like', 'count': len(account)}])
board(None, 'Everything you like', 'account', account, summary_account,
      words=[{'label': 'About you', 'lines': ['Runs a small bakery with her brother', 'Likes things plain and warm']}])
above = [dict(p, inheritedFrom=CRUMB) for p in crumb if p['id'] in ('c-window', 'c-crust', 'c-quote', 'c-tiles')]
board('crumb-launch', 'Launch party', 'sub', launch, None, inherits=[{'key': 'crumb', 'title': 'Crumb and Co website', 'count': len(crumb)}, {'key': None, 'title': 'Everything you like', 'count': len(account)}], above=above)
board('wedding', 'Ana and Leo’s wedding', 'loop', wedding, None, inherits=[{'key': None, 'title': 'Everything you like', 'count': len(account)}])
board('garden', 'Garden club', 'loop', [], None, inherits=[{'key': None, 'title': 'Everything you like', 'count': len(account)}])
# The loop page's empty moodboard strip (ideas from the goal: a 10k plan is coaching).
board('running', 'Morning run plan', 'loop', [], None, inherits=[{'key': None, 'title': 'Everything you like', 'count': len(account)}])

def cover(name): return 'data:image/jpeg;base64,' + base64.b64encode(open(jpg(name, 360, 70), 'rb').read()).decode()
mood = {'v': 2, 'id': 'fx-demo-moodboards', 'ts': 1793379600000, 'from': 'mac', 'body': {'kind': 'snapshot', 'name': 'moodboards', 'rev': 7, 'data': {
 'boards': [
  {'key': None, 'title': 'Everything you like', 'level': 'account', 'count': len(account), 'cover': cover('azulejo'), 'updatedAt': ago(30)},
  {'key': 'crumb', 'title': 'Crumb and Co website', 'level': 'loop', 'count': len(crumb), 'cover': cover('window'), 'updatedAt': ago(4)},
  {'key': 'crumb-launch', 'title': 'Launch party', 'level': 'sub', 'parent': 'crumb', 'count': len(launch), 'cover': cover('market'), 'updatedAt': ago(26)},
  {'key': 'wedding', 'title': 'Ana and Leo’s wedding', 'level': 'loop', 'count': len(wedding), 'cover': cover('table'), 'updatedAt': ago(15)},
  {'key': 'garden', 'title': 'Garden club', 'level': 'loop', 'count': 0},
 ],
 'inbox': {'waiting': [{'id': 'mb_w1', 'kind': 'image', 'title': 'Ceramic cups', 'savedAt': ago(1), 'from': 'share'}],
  'filed': [
   {'id': 'c-window', 'kind': 'image', 'title': 'Bakery window at dusk', 'from': 'phone', 'board': 'crumb', 'boardTitle': 'Crumb and Co website', 'by': 'claude', 'reason': 'it matches the warm bakery colors you pinned', 'at': ago(3)},
   {'id': 'w-table', 'kind': 'image', 'title': 'Long table under lights', 'from': 'share', 'board': 'wedding', 'boardTitle': 'Ana and Leo’s wedding', 'by': 'claude', 'reason': 'it’s a table setting, and the wedding is the only event with dinner', 'at': ago(14)},
   {'id': 'a-fonts', 'kind': 'link', 'title': 'Klim Type Foundry', 'from': 'mac', 'board': None, 'boardTitle': 'Everything you like', 'by': 'claude', 'reason': 'it’s about type in general, not one loop', 'at': ago(60), 'movedTo': 'crumb'},
   {'id': 'l-lanterns', 'kind': 'link', 'title': 'Paper lanterns', 'from': 'phone', 'board': 'crumb-launch', 'boardTitle': 'Launch party', 'by': 'you', 'reason': 'You saved it here from your phone.', 'at': ago(25)},
  ], 'sorting': True}}}}
json.dump(mood, open(os.path.join(out, 'moodboards.json'), 'w'), ensure_ascii=False, indent=1)
shutil.rmtree(tmp)  # its own temp folder, always
print('ok', sorted(os.listdir(pics)))
