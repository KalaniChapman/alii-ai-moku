#!/usr/bin/env python3
"""Print the rules page to a PDF. Usage: python3 tools/build_rules_pdf.py rules.pdf
Needs: pip install playwright pillow, and Chrome."""
import io, os, sys
from PIL import Image
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
	b = p.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"), args=["--no-sandbox"])
	g = b.new_page()
	# JPEG pictures go into a PDF as they are; WebP ones would be unpacked, at ten times the size
	def jpeg(route):
		f = io.BytesIO()
		im = Image.open(route.request.url.removeprefix("file://"))
		im.resize((round(im.width * 0.8), round(im.height * 0.8)), Image.LANCZOS).save(f, "JPEG", quality=84)
		route.fulfill(body=f.getvalue(), content_type="image/jpeg")
	g.route("**/*.webp", jpeg)
	g.goto("file://" + os.path.abspath("public/rules.html"))
	g.wait_for_timeout(1500)
	g.pdf(path=sys.argv[1], prefer_css_page_size=True, print_background=True, display_header_footer=True, outline=True, tagged=True, header_template="<span></span>",
		footer_template='<div style="font:8px sans-serif;width:100%;text-align:center;color:#777">Aliʻi Ai Moku™ was created by Kalani L. Chapman © · <span class="pageNumber"></span> / <span class="totalPages"></span></div>')
	b.close()
