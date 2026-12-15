#!/usr/bin/env python3
"""Fit the background photo to the moku polygons.

Detects land in the photo (pixels where blue barely exceeds green), then searches for the
scale and offset that best overlay the moku polygons on it, weighting every island equally.
Writes src/data/background.json: where to draw the photo, in board (SVG) coordinates.

Usage: python3 tools/align_background.py public/map.jpg src/data/board.json src/data/background.json
"""
import json
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.optimize import minimize

sys.path.insert(0, "tools")
from convert_board import parse_path  # noqa: E402


def main(photo: str, board_path: str, out: str) -> None:
	im = np.array(Image.open(photo).convert("RGB")).astype(int)
	H, W = im.shape[:2]
	land = (im[..., 2] - im[..., 1]) < 22
	board = json.load(open(board_path, encoding="utf-8"))
	islands = {}
	for r in board["regions"]:
		if r["kind"] == "moku":
			islands.setdefault(r["island"], []).append(parse_path(r["path"]))

	# Starting guess: the alignment the Godot project used
	b = board["bounds"]
	s = min(1655 / (b[2] - b[0]), 1122 / (b[3] - b[1]))
	ix, iy, iw, ih = b[0] - 5, b[1] - 6, 1655 / s, 1122 / s
	p0 = np.array([W / iw, H / ih, -ix * W / iw, -iy * H / ih])

	def draw(polys, p):
		ax, ay, cx, cy = p
		m = Image.new("L", (W, H), 0)
		d = ImageDraw.Draw(m)
		for poly in polys:
			d.polygon([(x * ax + cx, y * ay + cy) for x, y in poly], fill=255)
		return m

	# Only compare land near each island, so reefs and shallows elsewhere don't count
	windows = {n: np.array(draw(ps, p0).filter(ImageFilter.MaxFilter(61))) > 0 for n, ps in islands.items()}

	def ious(p):
		res = {}
		for n, ps in islands.items():
			M = np.array(draw(ps, p)) > 0
			L = land & windows[n]
			res[n] = (M & L).sum() / max(1, (M | L).sum())
		return res

	step = [p0, p0 + [0.01, 0, 0, 0], p0 + [0, 0.01, 0, 0], p0 + [0, 0, 5, 0], p0 + [0, 0, 0, 5]]
	fit = minimize(lambda p: -np.mean(list(ious(p).values())), p0, method="Nelder-Mead",
		options={"xatol": 0.01, "fatol": 1e-5, "maxiter": 600, "initial_simplex": step})
	ax, ay, cx, cy = fit.x
	for n, v in ious(fit.x).items():
		print(f"{n:12s} overlap {v:.2f}")
	bg = {k: round(float(v), 3) for k, v in {"x": -cx / ax, "y": -cy / ay, "width": W / ax, "height": H / ay}.items()}
	json.dump(bg, open(out, "w"), indent=1)
	print("background:", bg)


if __name__ == "__main__":
	main(*sys.argv[1:4])
