#!/usr/bin/env python3
"""Bundle dist/ into one self-contained HTML file (images inlined) for sharing a preview.
Usage: npm run build && python3 tools/build_preview.py preview.html"""
import base64, glob, os, re, sys

def uri(p, mime):
	return f"data:{mime};base64," + base64.b64encode(open(p, "rb").read()).decode()

html = open("dist/index.html").read()
js = open(glob.glob("dist/assets/*.js")[0]).read()
css = open(glob.glob("dist/assets/*.css")[0]).read()
js = re.sub(r'[`"]map\.jpg[`"]', '"' + uri("public/map.jpg", "image/jpeg") + '"', js)
js = re.sub(r"`units/\$\{(\w+)\}\.png`", lambda m: f"(ICONS[{m.group(1)}])", js)
icons = "const ICONS={" + ",".join(f'"{os.path.basename(p)[:-4]}":"{uri(p, "image/png")}"' for p in glob.glob("public/units/*.png")) + "};"
html = re.sub(r'<script type="module" crossorigin src="[^"]+"></script>', "", html)
html = re.sub(r'<link rel="stylesheet"[^>]+>', lambda m: f"<style>{css}</style>", html)
html = html.replace("</body>", f'<script type="module">{icons}{js}</script></body>')
open(sys.argv[1], "w").write(html)
print(f"wrote {sys.argv[1]} ({len(html) // 1024} KB)")
