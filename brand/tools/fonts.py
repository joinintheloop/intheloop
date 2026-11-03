"""Usage: python3 brand/tools/fonts.py <dir with Figtree.ttf and Fraunces.ttf>   (needs fontTools, brotli)
       python3 brand/tools/fonts.py --ios-figtree <Figtree.ttf or .woff2>   (only the iPhone's Figtree cut)

Builds the identity's fonts for the apps from the variable TTFs (Google Fonts, SIL OFL 1.1):
  src/app/renderer/src/assets/fonts/Figtree.woff2, Fraunces.woff2   the Mac app: full, variable
  ios/Resources/Assets.xcassets/Fraunces.dataset/Fraunces-Regular.ttf   iOS: Claude's words, one
    static cut (weight 450, optical size 30, SOFT 100, WONK 0)
  ios/Resources/Assets.xcassets/Figtree.dataset/Figtree-SemiBold.ttf   iOS titles: one static cut
    (weight 600, ADR-077)
Both iOS cuts are Latin only and registered on first use (Theme.swift). The website's own subsets
in web/fonts are smaller and only cover the page's text.
"""
import os, sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))

LATIN = list(range(0x20, 0x7f)) + list(range(0xa0, 0x180)) + [
    0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2026, 0x2032, 0x2033, 0x20ac, 0x2122, 0x2190, 0x2192]


def static_cut(src, axes, family, style, weight_class, note, out):
    """One static, Latin-only instance of a variable font, named so CoreText finds it."""
    f = instancer.instantiateVariableFont(TTFont(src), axes)
    f.flavor = None
    opts = subset.Options()
    opts.layout_features = ['kern', 'liga', 'calt', 'ccmp', 'locl', 'mark', 'mkmk', 'onum', 'lnum', 'pnum', 'tnum']
    opts.name_IDs = ['*']
    opts.notdef_outline = True
    s = subset.Subsetter(opts)
    s.populate(unicodes=LATIN)
    s.subset(f)
    n = f['name']
    for rec in list(n.names):
        if rec.nameID in (1, 2, 3, 4, 6, 16, 17, 25):
            n.removeNames(nameID=rec.nameID)
    ps = f'{family}-{style.replace(" ", "")}'
    for nid, v in ((1, family), (2, style), (4, f'{family} {style}'), (6, ps)):
        n.setName(v, nid, 3, 1, 0x409)
        n.setName(v, nid, 1, 0, 0)
    n.setName(f'{family} {style} (In the Loop {note})', 3, 3, 1, 0x409)
    f['OS/2'].usWeightClass = weight_class
    f.save(out)
    print(out)


def ios_figtree(src):
    static_cut(src, {'wght': 600}, 'Figtree', 'SemiBold', 600, 'titles: wght 600',
               os.path.join(ROOT, 'ios/Resources/Assets.xcassets/Figtree.dataset/Figtree-SemiBold.ttf'))


if sys.argv[1] == '--ios-figtree':
    ios_figtree(sys.argv[2])
    sys.exit(0)

src = sys.argv[1]

for name in ('Figtree', 'Fraunces'):
    f = TTFont(os.path.join(src, f'{name}.ttf'))
    f.flavor = 'woff2'
    out = os.path.join(ROOT, 'src/app/renderer/src/assets/fonts', f'{name}.woff2')
    f.save(out)
    print(out)

# Fraunces Regular keeps its old name for the cut, since `Theme.swift` registers it by name.
static_cut(os.path.join(src, 'Fraunces.ttf'), {'wght': 450, 'opsz': 30, 'SOFT': 100, 'WONK': 0},
           'Fraunces', 'Regular', 400, "Claude's words: wght 450, opsz 30, SOFT 100, WONK 0",
           os.path.join(ROOT, 'ios/Resources/Assets.xcassets/Fraunces.dataset/Fraunces-Regular.ttf'))
ios_figtree(os.path.join(src, 'Figtree.ttf'))
