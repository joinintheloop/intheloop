import sys, json
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.boundsPen import BoundsPen
src, wght, out = sys.argv[1], float(sys.argv[2]), sys.argv[3]
f = TTFont(src)
axes = {a.axisTag: a.defaultValue for a in f['fvar'].axes}
axes['wght'] = wght
inst = instantiateVariableFont(f, axes)
gs = inst.getGlyphSet(); cmap = inst.getBestCmap()
res = {'upm': inst['head'].unitsPerEm, 'xh': getattr(inst['OS/2'],'sxHeight',0), 'cap': getattr(inst['OS/2'],'sCapHeight',0), 'glyphs': {}}
for ch in sys.argv[4]:
    g = cmap[ord(ch)]; pen = SVGPathPen(gs); gs[g].draw(pen); bp = BoundsPen(gs); gs[g].draw(bp)
    res['glyphs'][ch] = {'d': pen.getCommands(), 'adv': gs[g].width, 'bounds': bp.bounds}
json.dump(res, open(out,'w'))
print(res['upm'], res['xh'], {k:(v['adv'],v['bounds']) for k,v in res['glyphs'].items()})
