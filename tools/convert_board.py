#!/usr/bin/env python3
"""Convert the Godot project's complete_polygon_data.json into the web app's board.json.

- Gives every region a stable ASCII id plus its display name
- Fixes known text-encoding damage in names
- Tags each region with its island (moku) or channel flag (sea zones)
- Sets moku income (3, or 1 for Ni'ihau and Kaho'olawe)
- Reports data problems (asymmetric adjacency, beaches on non-adjacent sea zones)

Usage: python3 tools/convert_board.py tools/complete_polygon_data.json src/data/board.json
"""
import json
import re
import sys
import unicodedata

NAME_FIXES = {
	"'AlenuihāhÄ Channel": "'Alenuihāhā Channel",
	"Hana": "Hāna",
	"Ka'u": "Ka'ū",
}

ISLAND_OF = {
	"Ni'ihau": "Ni'ihau",
	"Hanalei": "Kaua'i", "Kawaihau": "Kaua'i", "Līhu'e": "Kaua'i", "Kōloa": "Kaua'i", "Waimea": "Kaua'i",
	"Waialua": "O'ahu", "Ko'olauloa": "O'ahu", "Ko'olaupoko": "O'ahu", "Kona, O'ahu": "O'ahu",
	"'Ewa": "O'ahu", "Wai'anae": "O'ahu",
	"Kaluako'i-Pālā'au": "Moloka'i", "Kona, Moloka'i": "Moloka'i", "Ko'olau-Hālawa": "Moloka'i",
	"Kona, Lāna'i": "Lāna'i", "Ko'olau, Lāna'i": "Lāna'i",
	"Kaho'olawe": "Kaho'olawe",
	"Lāhainā": "Maui", "Wailuku": "Maui", "Hāmākua, Maui": "Maui", "Ko'olau, Maui": "Maui",
	"Hāna": "Maui", "Kaupō": "Maui", "Honua'ula": "Maui",
	"Kohala": "Hawai'i", "Hāmākua, Hawai'i": "Hawai'i", "Hilo": "Hawai'i", "Puna": "Hawai'i",
	"Ka'ū": "Hawai'i", "Kona, Hawai'i": "Hawai'i",
}

# The source data types the ʻokina as a straight apostrophe; display names use the real letter
OKINA = "\u02bb"


def display(name: str) -> str:
	return name.replace("'", OKINA)


LOW_INCOME = {"Ni'ihau", "Kaho'olawe"}

# Beach records that contradict the adjacency data. Adjacency is treated as correct.
BEACH_FIXES = {
	("Kaho'olawe", "M2"): "M4",
}


def parse_path(d: str) -> list:
	"""Parse an SVG path made of straight-line commands (M m L l H h V v Z z) into points."""
	tokens = re.findall(r"[MmLlHhVvZz]|-?\d*\.?\d+(?:e-?\d+)?", d)
	pts, x, y, cmd, i = [], 0.0, 0.0, None, 0
	while i < len(tokens):
		t = tokens[i]
		if t.isalpha():
			cmd = t
			i += 1
			if cmd in "Zz":
				continue
			continue
		if cmd in "Mm":
			dx, dy = float(tokens[i]), float(tokens[i + 1]); i += 2
			x, y = (x + dx, y + dy) if cmd == "m" else (dx, dy)
			cmd = "l" if cmd == "m" else "L"  # implicit lineto after moveto
		elif cmd in "Ll":
			dx, dy = float(tokens[i]), float(tokens[i + 1]); i += 2
			x, y = (x + dx, y + dy) if cmd == "l" else (dx, dy)
		elif cmd in "Hh":
			v = float(tokens[i]); i += 1
			x = x + v if cmd == "h" else v
		elif cmd in "Vv":
			v = float(tokens[i]); i += 1
			y = y + v if cmd == "v" else v
		else:
			raise ValueError(f"unsupported path command {cmd}")
		pts.append((x, y))
	return pts


def inside(px: float, py: float, poly: list) -> bool:
	n, c = len(poly), False
	for k in range(n):
		(x1, y1), (x2, y2) = poly[k], poly[(k + 1) % n]
		if (y1 > py) != (y2 > py) and px < (x2 - x1) * (py - y1) / (y2 - y1) + x1:
			c = not c
	return c


def edge_distance(px: float, py: float, poly: list) -> float:
	best = float("inf")
	for k in range(len(poly)):
		(x1, y1), (x2, y2) = poly[k], poly[(k + 1) % len(poly)]
		dx, dy = x2 - x1, y2 - y1
		L = dx * dx + dy * dy
		t = 0 if L == 0 else max(0, min(1, ((px - x1) * dx + (py - y1) * dy) / L))
		qx, qy = x1 + t * dx, y1 + t * dy
		best = min(best, ((px - qx) ** 2 + (py - qy) ** 2) ** 0.5)
	return best


def label_point(poly: list, holes: list = ()) -> list:
	"""Point inside the polygon farthest from its edges (grid search), for labels and unit stacks.
	For sea zones, `holes` are the moku polygons, which the sea polygons overlap."""
	xs, ys = [p[0] for p in poly], [p[1] for p in poly]
	best, bp = -1, None
	steps = 60
	for i in range(steps + 1):
		for j in range(steps + 1):
			px = min(xs) + (max(xs) - min(xs)) * i / steps
			py = min(ys) + (max(ys) - min(ys)) * j / steps
			if inside(px, py, poly) and not any(inside(px, py, h) for h in holes):
				dd = min([edge_distance(px, py, poly)] + [edge_distance(px, py, h) for h in holes])
				if dd > best:
					best, bp = dd, (px, py)
	return [round(bp[0], 2), round(bp[1], 2)]


def slug(name: str) -> str:
	s = unicodedata.normalize("NFKD", name)
	s = "".join(c for c in s if not unicodedata.combining(c))
	s = s.lower().replace("'", "")
	s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
	return s


def main(src: str, dst: str) -> None:
	raw = json.load(open(src, encoding="utf-8"))["regions"]
	fix = lambda n: NAME_FIXES.get(n, n)
	names = [fix(r["name"]) for r in raw]
	ids = {n: slug(n) for n in names}
	assert len(set(ids.values())) == len(ids), "slug collision"

	adj = {fix(r["name"]): [fix(a) for a in r["adjacent_to"]] for r in raw}
	problems = []
	for a, ns in adj.items():
		for b in ns:
			if b not in adj:
				problems.append(f"{a}: unknown neighbour {b}")
			elif a not in adj[b]:
				problems.append(f"{a} -> {b} not symmetric")

	regions = []
	for r in raw:
		name = fix(r["name"])
		kind = "moku" if r["type"] == "moku" else "sea"
		entry = {
			"id": ids[name],
			"name": display(name),
			"kind": kind,
			"adjacent": sorted(ids[a] for a in adj[name]),
			"path": r["path"],
		}
		poly = parse_path(r["path"])
		holes = [parse_path(m["path"]) for m in raw if m["type"] == "moku"] if kind == "sea" else []
		entry["label"] = label_point(poly, holes)
		if kind == "moku":
			entry["island"] = display(ISLAND_OF[name])
			entry["income"] = 1 if name in LOW_INCOME else 3
			beaches = []
			for b in r.get("beaches", []):
				sea = fix(b["sea_zone"])
				sea = BEACH_FIXES.get((name, sea), sea)
				if sea not in adj[name]:
					problems.append(f"{name}: beach on {sea}, which is not adjacent")
				beaches.append({"sea": ids[sea], "point": b["shore_point"]})
			adjacent_seas = [a for a in adj[name] if a in adj and a not in ISLAND_OF]
			if not beaches:
				problems.append(f"{name}: no beaches defined")
			entry["beaches"] = beaches
			entry["coastalSeas"] = sorted(ids[a] for a in adjacent_seas)
		else:
			entry["channel"] = "Channel" in name
		regions.append(entry)

	# Crossing points between neighbouring sea zones (middle of their shared border), so
	# waʻa routes are drawn through open water rather than straight across islands
	pts_by_id = {e["id"]: parse_path(r["path"]) for e, r in zip(regions, raw)}
	for e in regions:
		if e["kind"] != "sea":
			continue
		gates = {}
		for n in e["adjacent"]:
			other = next(x for x in regions if x["id"] == n)
			if other["kind"] != "sea":
				continue
			shared = [p for p in pts_by_id[e["id"]] if any(abs(p[0] - q[0]) + abs(p[1] - q[1]) < 4 for q in pts_by_id[n])]
			if shared:
				xs, ys = [p[0] for p in shared], [p[1] for p in shared]
				# middle of the shared border: midpoint of its two farthest-apart vertices
				a, b = max(((p, q) for p in shared for q in shared), key=lambda pq: (pq[0][0] - pq[1][0]) ** 2 + (pq[0][1] - pq[1][1]) ** 2)
				gates[n] = [round((a[0] + b[0]) / 2, 2), round((a[1] + b[1]) / 2, 2)]
			else:
				problems.append(f"{e['name']} and {other['name']} are adjacent but share no border points")
		e["gates"] = gates

	# Impassable borders (cliffs, mountains): moku that share a border but are not adjacent.
	# Drawn as thick black lines, as on the printed board.
	impassable = []
	mokus = [e for e in regions if e["kind"] == "moku"]
	for i, a in enumerate(mokus):
		for b in mokus[i + 1:]:
			if a["island"] != b["island"] or b["id"] in a["adjacent"]:
				continue
			pa, pb = pts_by_id[a["id"]], pts_by_id[b["id"]]
			# a's corners lying on b's outline (a corner may sit partway along one of b's edges)
			idx = [k for k, p in enumerate(pa) if edge_distance(p[0], p[1], pb) < 1.5]
			if len(idx) < 2:
				continue  # touching at a corner only
			# the shared run of vertices, in order, allowing it to wrap past the polygon's start
			n = len(pa)
			gaps = [((idx[(k + 1) % len(idx)] - idx[k]) % n, k) for k in range(len(idx))]
			_, last = max(gaps)
			run = idx[last + 1:] + idx[:last + 1]
			impassable.append({"between": [a["id"], b["id"]], "points": [[round(pa[k][0], 2), round(pa[k][1], 2)] for k in run]})

	all_pts = [p for r in raw for p in parse_path(r["path"])]
	bounds = [min(p[0] for p in all_pts), min(p[1] for p in all_pts), max(p[0] for p in all_pts), max(p[1] for p in all_pts)]
	json.dump({"bounds": [round(b, 3) for b in bounds], "impassable": impassable, "regions": regions}, open(dst, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
	moku = sum(1 for r in regions if r["kind"] == "moku")
	print(f"impassable borders: {[i['between'] for i in impassable]}")
	print(f"wrote {len(regions)} regions ({moku} moku, {len(regions) - moku} sea zones) to {dst}")
	for p in problems:
		print("DATA PROBLEM:", p)


if __name__ == "__main__":
	main(sys.argv[1], sys.argv[2])
