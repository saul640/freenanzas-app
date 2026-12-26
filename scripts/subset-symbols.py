"""Generate Material Symbols Rounded subset from the licensed project font.

Install fonttools[woff] then run python3 scripts/subset-symbols.py.
The full Apache 2.0 source and license remain in public/fonts.
"""
import re
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

root = Path(__file__).resolve().parents[1]
source = root / "public/fonts/material-symbols-rounded.woff2"
target = root / "src/fonts/symbols.woff2"
font = TTFont(source, recalcTimestamp=False)
chars = {glyph: chr(code) for code, glyph in font.getBestCmap().items() if code < 128}
symbols = set()
texts = [p.read_text(encoding='utf-8') for p in sorted((root / "src").rglob("*"))
         if p.suffix in ('.js', '.jsx', '.css') and '.test.' not in p.name]
words = set(re.findall(r'[a-z0-9_]+', '\n'.join(texts)))
for lookup in font["GSUB"].table.LookupList.Lookup:
    for section in lookup.SubTable:
        ligatures = getattr(getattr(section, 'ExtSubTable', section), 'ligatures', {})
        for initial, group in list(ligatures.items()):
            keep = []
            for ligature in group:
                word = ''.join(chars.get(key, '?') for key in [initial, *ligature.Component])
                if word in words:
                    symbols.add(word)
                    keep.append(ligature)
            if keep:
                ligatures[initial] = keep
            else:
                del ligatures[initial]
required = set(re.findall(r'material-symbols-rounded[^>]{0,180}>([a-z_0-9]+)<', '\n'.join(texts)))
if required - symbols:
    raise SystemExit(f"Unknown symbols: {sorted(required - symbols)}")
options = subset.Options()
options.layout_features = ['*']
options.glyph_names = True
subsetter = subset.Subsetter(options=options)
subsetter.populate(text='abcdefghijklmnopqrstuvwxyz_0123456789 ')
subsetter.subset(font)
instantiateVariableFont(font, {"wght": 400, "opsz": 24, "GRAD": 0}, inplace=True)
font.flavor = 'woff2'
font.save(target)
print(f"{len(symbols)} symbols, {source.stat().st_size:,} -> {target.stat().st_size:,} bytes")
