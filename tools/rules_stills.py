#!/usr/bin/env python3
"""Make the pictures for the rules (public/rules/*.webp) from the game itself.

Each picture is a small position set up with the game's own engine, photographed in a browser
with numbered markers drawn on top. Run it again after changing how the game looks:

	npm run dev                      (in another window)
	python3 tools/rules_stills.py [name ...]

Needs: pip install playwright pillow, and Chrome."""
import io, os, sys
from PIL import Image
from playwright.sync_api import sync_playwright

OUT = "public/rules"
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
ONLY = set(a for a in sys.argv[1:] if "=" not in a)

# Sets up a position. owner: {moku: player}; units: {moku: [player, "pololu koa koa"]};
# waa: [[player, moku or null, sea, "units aboard", type?]]
SETUP = """async (p) => {
	const S = await import('/src/engine/state.ts');
	const names = ['Kahekili', 'Kalaniʻōpuʻu', 'Peleʻioholani', 'Kāʻeokūlani'];
	const s = S.createGame(names.slice(0, p.players ?? 4), p.seed ?? 5);
	const colours = ['#d94c3d', '#2f7fd8', '#e0b52c', '#3aa35b'];
	s.players.forEach((x, i) => { x.colour = colours[i]; x.mana = (p.mana ?? [1, 1, 1, 1])[i]; x.standing = p.standing?.[i]; });
	s.round = p.round ?? 3;
	s.options = { deal: 'random', placement: 'random', hotseatPrivacy: false };
	s.turnOrder = p.order ?? [0, 1, 2, 3].slice(0, p.players ?? 4);
	for (const [m, o] of Object.entries(p.owner ?? {})) s.owner[m] = o;
	for (const [m, [o, list]] of Object.entries(p.units ?? {})) {
		s.owner[m] = o;
		for (const t of list.split(' ')) S.addUnit(s, t, o, { at: 'moku', moku: m });
	}
	for (const [o, m, sea, list, type] of p.waa ?? []) {
		const w = S.addWaa(s, type ?? 'waa', o, m ? { state: 'beached', moku: m, sea } : { state: 'sea', sea });
		for (const t of list ? list.split(' ') : []) S.addUnit(s, t, o, { at: 'waa', waa: w.id });
	}
	s.phase = p.phase ?? { name: 'kauwela', submitted: {} };
	aam.load(s);
}"""

MARK = """([n, x, y]) => {
	const d = document.createElement('div');
	d.className = 'still-mark';
	d.textContent = n;
	d.style.cssText = `position:fixed;left:${x - 13}px;top:${y - 13}px;width:26px;height:26px;border-radius:50%;background:#ffd54a;color:#1a1200;font:700 16px/26px "Noto Sans",sans-serif;text-align:center;box-shadow:0 0 0 2.5px #1a1200,0 2px 8px #000;z-index:99`;
	document.body.append(d);
}"""

# Draws moves on the board. Each arrow: {from, to: [x, y] on the board, kind, by: player, n: a number,
# bend: how far it curves}. Kinds: march and sail (solid and dashed), board (dotted: on or off a waʻa),
# attack (ends in crossed swords), no (a move that isn't allowed).
ARROWS = """([arrows, viewW]) => {
	const svg = document.querySelector('#board svg');
	const k = viewW / svg.getBoundingClientRect().width; // board units in one screen pixel
	const NS = 'http://www.w3.org/2000/svg';
	const colours = ['#ff5a45', '#3d9bff', '#f5c53a', '#3ecb72'];
	const el = (t, a, p) => { const e = document.createElementNS(NS, t); for (const [x, v] of Object.entries(a)) e.setAttribute(x, v); p.append(e); return e; };
	svg.querySelector('.still-arrows')?.remove();
	const g = el('g', { class: 'still-arrows', 'pointer-events': 'none' }, svg);
	for (const a of arrows) {
		const [x0, y0] = a.from, [x1, y1] = a.to;
		const len = Math.hypot(x1 - x0, y1 - y0) || 1;
		const b = (a.bend ?? 0.18) * len;
		const cx = (x0 + x1) / 2 + ((y1 - y0) / len) * b, cy = (y0 + y1) / 2 - ((x1 - x0) / len) * b;
		const tl = Math.hypot(x1 - cx, y1 - cy) || 1, ux = (x1 - cx) / tl, uy = (y1 - cy) / tl;
		const c = a.kind === 'no' ? '#e9edf2' : colours[a.by ?? 0];
		const W = (a.kind === 'board' ? 5 : 8) * k, H = (a.kind === 'board' ? 20 : 27) * k;
		const ex = x1 - ux * H * 0.8, ey = y1 - uy * H * 0.8;
		const d = `M ${x0} ${y0} Q ${cx} ${cy} ${ex} ${ey}`;
		const dash = a.kind === 'sail' || a.sea ? `${18 * k} ${11 * k}` : a.kind === 'board' ? `${0.1 * k} ${10 * k}` : a.kind === 'no' ? `${9 * k} ${8 * k}` : 'none';
		const head = `${x1},${y1} ${x1 - ux * H - uy * H * 0.55},${y1 - uy * H + ux * H * 0.55} ${x1 - ux * H + uy * H * 0.55},${y1 - uy * H - ux * H * 0.55}`;
		for (const [w, col] of [[W + 6 * k, '#0b1420'], [W, c]]) {
			el('path', { d, fill: 'none', stroke: col, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-dasharray': dash }, g);
			el('polygon', { points: head, fill: col, stroke: col, 'stroke-width': col === c ? 0 : 6 * k, 'stroke-linejoin': 'round' }, g);
		}
		const mx = (x0 + 2 * cx + x1) / 4, my = (y0 + 2 * cy + y1) / 4;
		const badge = (x, y, text, fill, ink, r, size) => {
			el('circle', { cx: x, cy: y, r: r * k, fill, stroke: '#0b1420', 'stroke-width': 3 * k }, g);
			const t = el('text', { x, y: y + size * 0.35 * k, 'text-anchor': 'middle', fill: ink, 'font-size': size * k, 'font-weight': 700, 'font-family': 'Noto Sans, sans-serif' }, g);
			t.textContent = text;
		};
		if (a.kind === 'attack') badge(a.at?.[0] ?? mx, a.at?.[1] ?? my, '⚔', '#c8321f', '#fff', 21, 27);
		if (a.kind === 'no') badge(mx, my, '✕', '#c8321f', '#fff', 18, 24);
		if (a.ok) badge(mx, my, '✓', '#2f7d4f', '#fff', 18, 24);
		if (a.n) badge(a.nat?.[0] ?? x0 + (cx - x0) * 0.5, a.nat?.[1] ?? y0 + (cy - y0) * 0.5, a.n, '#ffd54a', '#1a1200', 18, 24);
	}
}"""

# Plays orders through the engine and keeps the replay. Units are named by where they start:
# "kaupo/koa pololu" is a koa and a pololū from Kaupō, "w0/..." units aboard the first waʻa.
PLAY = """async (orders) => {
	const K = await import('/src/engine/kauwela.ts');
	const base = structuredClone(aam.game);
	const waa = Object.values(base.waa).map((w) => w.id);
	const pick = (sel) => {
		const [place, list] = sel.split('/');
		const there = Object.values(base.units).filter((u) => place[0] === 'w' && /^w\\d+$/.test(place) ? u.location.waa === waa[place.slice(1)] : u.location.moku === place);
		const all = list === 'all' ? there : list.split(' ').map((t) => there.splice(there.findIndex((u) => u.type === t), 1)[0]);
		if (all.some((u) => !u)) throw new Error('no such units: ' + sel);
		return all.map((u) => u.id);
	};
	let s = base;
	for (const pid of base.turnOrder) {
		const o = orders[pid] ?? {};
		const r = K.submitKauwela(s, pid, {
			land: (o.land ?? []).map(([sel, path, fromLanding]) => ({ units: sel.split('+').flatMap(pick), path, ...(fromLanding ? { fromLanding } : {}) })),
			waa: Object.fromEntries((o.waa ?? []).map(([i, acts]) => [waa[i], acts.map(([type, at, sel]) => ({ type, ...(type === 'move' ? { to: at } : at ? { moku: at } : {}), ...(sel ? { units: sel.split('+').flatMap(pick) } : {}) }))])),
			moku: o.moku, standing: base.players[pid].standing,
		});
		if (!r.ok) throw new Error(r.error);
		s = r.value;
	}
	window.example = { base, frames: s.replay.frames };
	return s.replay.frames.map((f) => f.label + ' | ' + f.log.join(' ; '));
}"""

SHOW = """(i) => {
	const { base, frames } = window.example;
	const f = i < 0 ? base : frames[i];
	aam.load({ ...structuredClone(base), units: structuredClone(f.units), waa: structuredClone(f.waa), owner: { ...f.owner }, phase: { name: 'over', winner: null } });
}"""

class Shot:
	def __init__(self, page):
		self.g = page

	def setup(self, **p):
		self.g.evaluate("document.querySelectorAll('.still-mark').forEach(e => e.remove())")
		self.g.evaluate("document.querySelector('#battle').replaceChildren(); document.querySelector('#battle').classList.remove('open')")
		self.g.evaluate(SETUP, p)
		self.g.wait_for_timeout(250)

	def look(self, x, y, w):
		"show the part of the board from x, y, w wide, filling the window's shape"
		b = self.g.evaluate("(() => { const r = document.querySelector('#board').getBoundingClientRect(); return [r.width, r.height]; })()")
		self.view = {"x": x, "y": y, "w": w, "h": w * b[1] / b[0]}
		self.g.evaluate("v => aam.look(v)", self.view)
		self.g.wait_for_timeout(100)

	def at(self, x, y):
		"a place on the board, in window pixels"
		return self.g.evaluate("([x, y]) => { const s = document.querySelector('#board svg'); const p = s.createSVGPoint(); p.x = x; p.y = y; const q = p.matrixTransform(s.getScreenCTM()); return [q.x, q.y]; }", [x, y])

	def mark(self, n, x, y):
		self.g.evaluate(MARK, [n, *self.at(x, y)])

	def mark_el(self, n, sel, dx=0, dy=0, where="left"):
		r = self.g.locator(sel).first.bounding_box()
		x = r["x"] + (0 if where == "left" else r["width"])
		self.g.evaluate(MARK, [n, x + dx, r["y"] + r["height"] / 2 + dy])

	def moku(self, m):
		self.g.evaluate("m => document.querySelector(`path[data-id='${m}']`).dispatchEvent(new MouseEvent('click', { bubbles: true }))", m)
		self.g.wait_for_timeout(120)

	def waa(self, i):
		self.g.evaluate("i => document.querySelector('g.waa').children[i].dispatchEvent(new MouseEvent('click', { bubbles: true }))", i)
		self.g.wait_for_timeout(120)

	def click(self, sel):
		self.g.locator(sel).first.click()
		self.g.wait_for_timeout(120)

	def pick(self, t, n=1):
		for _ in range(n):
			self.click(f'#orders [data-act=pick][data-type={t}][data-delta="1"]')

	def submit(self):
		self.click("[data-act=review]")
		self.click("[data-act=review-submit]")

	def example(self, name, view, setup, orders, panels, size=(908, 640), say=False):
		"""A worked example: play the orders, then one picture for each panel (frame number, arrows).
		Frame 0 is the board before anything happens."""
		self.setup(**setup)
		logs = self.g.evaluate(PLAY, {str(p): o for p, o in orders.items()})
		if say or "SAY" in os.environ:
			for i, l in enumerate(logs): print("   ", i, l)
		for n, (frame, arrows) in enumerate(panels, 1):
			self.g.evaluate(SHOW, frame)
			self.look(*view)
			self.g.evaluate(ARROWS, [arrows, view[2]])
			r = self.g.locator("#board").bounding_box()
			img = Image.open(io.BytesIO(self.g.screenshot(clip={"x": r["x"], "y": r["y"], "width": size[0], "height": size[1]}))).convert("RGB")
			img = img.resize((960, round(960 * size[1] / size[0])), Image.LANCZOS)
			f = f"{OUT}/{name}-{n}.webp"
			img.save(f, quality=84, method=6)
		print(name, len(panels), "pictures")

	def save(self, name, clip=None, sel=None, pad=0, settle=2800):
		self.g.mouse.move(2, 2)
		self.g.wait_for_timeout(settle)  # let highlights fade
		if sel:
			r = self.g.locator(sel).first.bounding_box()
			clip = (r["x"] - pad, r["y"] - pad, r["width"] + 2 * pad, r["height"] + 2 * pad)
		c = dict(zip(("x", "y", "width", "height"), clip)) if clip else None
		img = Image.open(io.BytesIO(self.g.screenshot(clip=c))).convert("RGB")
		img.save(f"{OUT}/{name}.webp", quality=84, method=6)
		print(name, img.size, os.path.getsize(f"{OUT}/{name}.webp") // 1024, "KB")
		return img

# Who holds what in the example games: each aliʻi on their home islands
HOME = {
	**{m: 0 for m in "lahaina wailuku hamakua-maui koolau-maui hana kaupo honuaula kona-lanai koolau-lanai".split()},
	**{m: 1 for m in "kohala hamakua-hawaii hilo puna kau kona-hawaii".split()},
	**{m: 2 for m in "waialua koolauloa koolaupoko kona-oahu ewa waianae kaluakoi-palaau kona-molokai koolau-halawa".split()},
	**{m: 3 for m in "hanalei kawaihau lihue koloa waimea".split()},
}
MAUI = (975, 330, 380)

def board(s):
	u = {m: [o, "pololu"] for m, o in HOME.items()}
	u["wailuku"] = [0, "alii maa koa pololu pololu"]; u["kohala"] = [1, "alii maa koa pololu pikoi pikoi"]
	u["ewa"] = [2, "alii maa koa pololu"]; u["lihue"] = [3, "alii maa koa pololu"]; u["hilo"] = [1, "pololu pololu pololu"]
	s.setup(units=u, waa=[[0, "wailuku", "m2"], [1, "kohala", "h5"], [2, "ewa", "o2"], [3, "lihue", "k2"], [1, None, "h1", "pololu pololu"]])
	s.look(-14, -21, 1675)
	r = s.g.locator("#board").bounding_box()
	s.save("board", clip=(r["x"], r["y"], r["width"], 612), settle=200)
	s.look(990, 400, 620)
	for n, x, y in ((1, 1340, 900), (2, 1225, 775), (3, 1180, 612), (4, 1378, 862), (5, 1284, 729), (6, 1414, 652), (7, 1508, 826)):
		s.mark(n, x, y)
	s.save("close", clip=(r["x"], r["y"], r["width"], 760), settle=200)

def home(s):
	s.setup(round=1, units={"kohala": [1, "alii maa koa pololu"], "hamakua-hawaii": [1, "pololu pololu"], "kona-hawaii": [1, "pololu pikoi"], "hilo": [1, "pololu pikoi"], "kau": [1, "pololu pololu"], "puna": [1, "pololu pololu pololu"], "hana": [0, "pololu"], "kaupo": [0, "pololu pikoi"], "honuaula": [0, "pololu"]},
		waa=[[1, "kohala", "h5"]], order=[0, 1, 2, 3])
	s.look(1190, 590, 400)
	s.mark(1, 1356, 742); s.mark(2, 1285, 730); s.mark(3, 1413, 766)
	r = s.g.locator("#board").bounding_box()
	s.save("setup", clip=(r["x"], r["y"], r["width"], 560), settle=200)

def march(s):
	s.setup(units={"wailuku": [0, "alii koa koa pololu pololu pololu"], "lahaina": [0, "pololu"], "honuaula": [1, "pololu pololu pikoi"], "kaupo": [1, "pololu"], "hana": [1, "pololu pololu"], "hamakua-maui": [0, "pololu"]}, owner={"koolau-maui": None})
	s.look(960, 385, 330)
	s.moku("wailuku"); s.pick("koa", 2); s.pick("pololu", 2)
	s.mark_el(1, "#orders .transfer > div", 140, -58); s.mark_el(2, "#orders .transfer .to", 140, -58); s.mark_el(3, "#orders .chips", 318, -24)
	s.mark(3, 1150, 541)
	r = s.g.locator("#board").bounding_box()
	s.save("march", clip=(0, 20, r["width"], 720), settle=200)

def odds(s):
	s.click('#orders .chip[data-id="honuaula"]')
	if s.g.locator("#orders [data-act=path-done]").count():
		s.click("#orders [data-act=path-done]")
	s.g.evaluate("document.querySelectorAll('.still-mark').forEach(e => e.remove())")
	s.save("odds", sel="#side .orders", pad=3)

def voyage(s):
	s.setup(units={"kohala": [1, "alii maa koa pololu pololu pikoi"], "hamakua-hawaii": [1, "pololu"], "kaupo": [0, "pololu pololu"], "hana": [0, "pololu"], "honuaula": [0, "pololu pololu pikoi"]}, owner={"koolau-maui": None},
		waa=[[1, "kohala", "h5"]], order=[1, 0, 2, 3])
	s.look(960, 430, 560)
	s.waa(0); s.pick("maa"); s.pick("koa"); s.pick("pololu", 2)
	s.mark_el(1, "#orders .transfer > div", 140, -60); s.mark_el(2, "#orders .transfer .to", 140, -60); s.mark_el(3, "#orders [data-act=waa-launch]", -6, 0)
	r = s.g.locator("#board").bounding_box()
	s.save("launch", clip=(0, 20, r["width"], 720), settle=200)
	s.g.evaluate("document.querySelectorAll('.still-mark').forEach(e => e.remove())")
	s.click("#orders [data-act=waa-launch]"); s.click('#orders .chip[data-id="alenuihaha-channel"]'); s.click('#orders .chip[data-id="m3"]'); s.click('#orders .chip[data-id="kaupo"]')
	s.mark_el(1, "#orders .voyage", 318, 0); s.mark_el(2, "#orders [data-op=beach]", 322, 0); s.mark_el(3, "#orders [data-op=land]", 322, 0); s.mark(4, 1222, 640)
	s.save("shore", clip=(0, 20, r["width"], 720))

def ar(kind, f, t, by=0, **more):
	return {"kind": kind, "from": f, "to": t, "by": by, **more}

# Places on the board that the arrows use
HANA, KAUPO, HONUA, WAILUKU, LAHAINA = [1243, 490], [1200, 509], [1148, 522], [1144, 475], [1072, 428]
M2, M3, M4, KAHO = [1136, 398], [1185, 576], [1051, 510], [1086, 551]
FILL = {"hamakua-maui": 0, "koolau-maui": None}

def steps(s):
	"the waʻa gets away before the march arrives"
	s.example("steps", (1085, 425, 240), dict(units={"hana": [1, "alii koa pololu pololu"], "kaupo": [0, "koa pololu pololu"], "honuaula": [0, "pololu"], "wailuku": [0, "alii pololu"]}, owner=FILL, waa=[[1, "hana", "m3"]]),
		{0: {"land": [["kaupo/all", ["hana"]]]}, 1: {"waa": [[0, [["embark", "hana", "hana/all"], ["launch"]]]]}},
		[(0, []), (1, [ar("sail", [1262, 500], [1200, 572], 1, bend=-0.25)]), (2, [ar("march", [1204, 520], [1238, 503], 0, bend=-0.3)])])

def raid(s):
	"launch, sail, land and fight"
	s.example("raid", (1012, 384, 296), dict(seed=SEEDS["raid"], units={"hana": [1, "alii koa koa maa pololu pololu"], "lahaina": [0, "koa pololu"], "wailuku": [0, "alii pololu"], "honuaula": [0, "pololu"]}, owner={**FILL, "kaupo": 1}, waa=[[1, "hana", "m3"]], order=[1, 0, 2, 3]),
		{1: {"waa": [[0, [["embark", "hana", "hana/koa koa maa pololu pololu"], ["launch"], ["move", "m4"], ["beach", "lahaina"]]]]}},
		[(0, []), (1, [ar("sail", [1270, 496], [1200, 574], 1, bend=-0.25)]), (2, [ar("sail", [1172, 580], [1070, 517], 1, bend=-0.2)]), (3, [ar("attack", [1044, 508], [1058, 434], 1, bend=0.2, sea=True)])])

def ferry(s):
	"march down to the shore, be picked up, and be dropped off, with the waʻa never beaching"
	s.example("ferry", (1028, 425, 262), dict(units={"hana": [0, "alii koa pololu"], "kaupo": [0, "maa pololu pololu"], "honuaula": [0, "pololu"], "wailuku": [0, "pololu"]}, owner={**FILL, "lahaina": 0}, waa=[[0, "hana", "m3"]]),
		{0: {"land": [["kaupo/maa pololu pololu", ["honuaula"]]], "waa": [[0, [["embark", "hana", "hana/koa"], ["launch"], ["embark", "honuaula", "kaupo/maa pololu pololu"], ["move", "m4"], ["land", "kahoolawe", "kaupo/pololu pololu"]]]]}},
		[(2, [ar("sail", [1270, 496], [1200, 574], 0, bend=-0.25, n=1), ar("march", [1196, 518], [1158, 530], 0, bend=0.3, n=2)]),
		 (3, [ar("board", [1150, 532], [1178, 572], 0, bend=-0.3)]), (4, [ar("sail", [1172, 580], [1070, 517], 0, bend=-0.2)]), (5, [ar("board", [1052, 528], [1080, 556], 0, bend=-0.4)])])

def marchon(s):
	"land, then march on and attack again"
	s.example("marchon", (1085, 425, 240), dict(seed=SEEDS["marchon"], mana=[1, 5, 1, 1], units={"kaupo": [0, "pololu pololu"], "hana": [0, "koa"], "honuaula": [0, "pololu"], "wailuku": [0, "alii pololu"]}, owner=FILL, waa=[[1, None, "m3", "alii koa koa maa pololu pololu"]], order=[1, 0, 2, 3]),
		{1: {"waa": [[0, [["beach", "kaupo"]]]], "land": [["w0/all", ["hana"], "kaupo"]]}},
		[(0, []), (1, [ar("attack", [1188, 572], [1200, 524], 1, bend=0.25, sea=True)]), (2, [ar("attack", [1206, 520], [1238, 502], 1, bend=-0.35)])])

def twosides(s):
	"two forces attacking one moku fight one after the other"
	s.example("twosides", (1085, 425, 240), dict(seed=SEEDS["twosides"], units={"honuaula": [1, "koa koa ihe pololu pololu"], "wailuku": [0, "koa pololu pololu"], "kaupo": [0, "koa maa pololu pololu"], "hana": [0, "alii"], "kahoolawe": [1, "alii"]}, owner=FILL),
		{0: {"land": [["wailuku/all", ["honuaula"]], ["kaupo/all", ["honuaula"]]]}},
		[(0, []), (1, [ar("attack", [1126, 474], [1136, 516], 0, bend=-0.3)]), (2, [ar("attack", [1192, 520], [1158, 526], 0, bend=0.35)])])

def gather(s):
	"an aliʻi with two moves picks up units on the way"
	s.example("gather", (1030, 392, 240), dict(seed=SEEDS["gather"], mana=[3, 1, 1, 1], units={"lahaina": [0, "alii koa"], "wailuku": [0, "maa pololu pololu pololu"], "honuaula": [1, "koa pololu"], "kaupo": [1, "pololu"]}, owner={**FILL, "hana": 1}),
		{0: {"land": [["lahaina/all+wailuku/maa pololu pololu", ["wailuku", "honuaula"]]]}},
		[(0, []), (1, [ar("march", [1078, 432], [1130, 478], 0, bend=0.25)]), (2, [ar("attack", [1128, 476], [1134, 516], 0, bend=-0.3)])])

def prize(s):
	"marching into an undefended moku takes the waʻa on its beach"
	s.example("beached", (1105, 440, 200), dict(units={"kaupo": [0, "koa pololu pololu"], "honuaula": [0, "pololu"], "wailuku": [0, "alii"]}, owner={**FILL, "hana": 1}, waa=[[1, "hana", "m3"]]),
		{0: {"land": [["kaupo/koa pololu", ["hana"]]]}},
		[(0, []), (1, [ar("march", [1204, 520], [1238, 503], 0, bend=-0.3)])])

def prizesea(s):
	"a waʻa captured at sea goes on with its captor"
	s.example("prize", (1010, 374, 312), dict(seed=SEEDS["prize"], units={"lahaina": [0, "alii"], "wailuku": [0, "pololu"], "kahoolawe": [0, "pololu"]}, owner={**FILL, "honuaula": 0, "kaupo": 0, "hana": 1}, waa=[[0, None, "m2", "koa koa maa maa pololu pololu pololu"], [1, None, "m3", "pololu pololu"]]),
		{0: {"waa": [[0, [["move", "m3"], ["move", "m4"]]]]}},
		[(0, []), (1, [ar("attack", [1154, 396], [1204, 570], 0, bend=1.25, sea=True)]), (2, [ar("sail", [1172, 580], [1072, 517], 0, bend=-0.2)])])

def where(s):
	"where units can march: every open border, but not across the cliffs"
	s.setup(units={"lihue": [3, "alii koa pololu"], "hanalei": [3, "pololu pololu"], "waimea": [1, "pololu"], "koloa": [3, "pololu"]}, owner={"kawaihau": None}, phase={"name": "over", "winner": None})
	v = (126, 10, 176); s.look(*v)
	s.g.evaluate(ARROWS, [[ar("march", [240, 70], [230, 55], 3, bend=0.1, ok=True), ar("march", [262, 72], [270, 57], 3, bend=0.1, ok=True), ar("march", [250, 98], [234, 114], 3, bend=0.2, ok=True), ar("attack", [236, 84], [206, 86], 3, bend=0.12), ar("no", [192, 34], [184, 61], 3, bend=0.1)], v[2]])
	r = s.g.locator("#board").bounding_box()
	s.save("where", clip=(r["x"], r["y"], r["width"], 600), settle=100)

def consolidate(s):
	"what is and isn't allowed in consolidation"
	s.setup(units={"wailuku": [0, "alii koa pololu pololu"], "lahaina": [0, "pololu"], "honuaula": [1, "pololu"], "kaupo": [0, "koa pololu"]}, owner={"hana": 1, "hamakua-maui": 0, "koolau-maui": None}, waa=[[0, None, "m4", "pololu pololu"]], phase={"name": "over", "winner": None})
	v = (1005, 385, 290); s.look(*v)
	s.g.evaluate(ARROWS, [[ar("march", [1130, 478], [1084, 440], 0, bend=-0.2, n="1"), ar("march", [1210, 515], [1244, 498], 0, bend=-0.3, n="2"), ar("no", [1120, 478], [1136, 516], 0, bend=-0.25), ar("board", [1058, 526], [1080, 552], 0, bend=-0.35, n="3"), ar("no", [1040, 500], [1014, 448], 0, bend=0.2)], v[2]])
	r = s.g.locator("#board").bounding_box()
	s.save("consolidate", clip=(r["x"], r["y"], r["width"], 700), settle=100)

def answers(s):
	"the three answers to a landing, and withdrawing out to sea"
	own = {**FILL, "hana": 0}
	u = {"kaupo": [0, "koa ihe pololu pololu"], "honuaula": [0, "pololu pololu"], "wailuku": [0, "alii"]}
	blue = [1, None, "m3", "alii koa koa maa pololu pololu pololu"]
	s.example("answer", (1092, 440, 212), dict(units=u, owner=own, waa=[blue]), {}, [
		(0, [ar("attack", [1214, 520], [1200, 566], 0, bend=-0.25, n="1"), ar("sail", [1172, 566], [1184, 524], 1, bend=0.3, n="2")]),
		(0, [ar("attack", [1182, 566], [1198, 524], 1, bend=0.2, sea=True)]),
		(0, [ar("march", [1188, 520], [1158, 528], 0, bend=0.3, n="1"), ar("sail", [1190, 566], [1204, 524], 1, bend=-0.2, n="2")])])
	u2 = {"honuaula": [0, "koa pololu pololu"], "wailuku": [0, "alii"], "kaupo": [1, "pololu"]}
	s.example("escape", (1020, 442, 216), dict(units=u2, owner=own, waa=[blue, [0, "honuaula", "m4"]]), {}, [
		(0, [ar("board", [1140, 530], [1112, 520], 0, bend=-0.5, n="1"), ar("sail", [1100, 518], [1060, 512], 0, bend=-0.3), ar("sail", [1180, 566], [1162, 530], 1, bend=0.2, n="2")])])
	s.example("trapped", (1020, 442, 216), dict(units=u2, owner=own, waa=[blue, [0, "honuaula", "m3"]]), {}, [
		(0, [ar("no", [1142, 528], [1120, 560], 0, bend=0.1), ar("attack", [1186, 566], [1166, 524], 1, bend=0.25, sea=True)])])

def fleet(s):
	s.setup(mana=[3, 1, 1, 1], units={"hana": [0, "pololu"], "kaupo": [0, "pololu"], "honuaula": [0, "pololu pololu"], "wailuku": [0, "pololu"], "kahoolawe": [1, "pololu"]}, waa=[[0, None, "m3", "alii koa maa"], [0, None, "m3", "pololu pololu pololu pikoi"], [0, "honuaula", "m4"]])
	s.look(1040, 440, 260)
	s.mark(1, 1169, 592); s.mark(2, 1201, 592); s.mark(3, 1103, 522)
	r = s.g.locator("#board").bounding_box()
	s.save("fleet", clip=(r["x"], r["y"] + 60, r["width"], 560), settle=200)

def fight(s, name, phases, crop=None):
	"play the replay to the first battle and step through it, keeping a picture at the phases asked for"
	s.click('[data-act=pb-speed][data-speed=slow]')
	s.g.wait_for_selector("#battle.open", timeout=30000)
	s.click("#battle [data-bt=next]")
	for i in range(1, max(phases) + 1):
		s.g.wait_for_timeout(1600)
		if i in phases:
			s.save(name + (f"-{phases.index(i) + 1}" if len(phases) > 1 else ""), sel="#battle .bt", settle=100)
		if i < max(phases): s.click("#battle [data-bt=next]")

def order_land(s, a, b, all_=True):
	s.moku(a); s.click("#orders [data-act=pick-all]"); s.click(f'#orders .chip[data-id="{b}"]')
	if s.g.locator("#orders [data-act=path-done]").count(): s.click("#orders [data-act=path-done]")

def land_battle(s):
	s.setup(players=2, seed=SEEDS["land"], units={"wailuku": [0, "alii koa koa maa ihe pikoi pololu pololu"], "honuaula": [1, "koa ihe pikoi pikoi pololu pololu"], "kaupo": [1, "pololu"]})
	order_land(s, "wailuku", "honuaula"); s.submit(); s.submit()
	fight(s, "battle", [1, 2])

def landing(s):
	s.setup(players=2, seed=SEEDS["landing"], units={"honuaula": [0, "maa ihe koa pololu pololu"], "wailuku": [0, "pololu"]}, waa=[[1, None, "m3", "alii koa koa maa pololu pololu pololu pololu"]], order=[1, 0])
	s.waa(0); s.click('#orders .chip[data-id="honuaula"]'); s.click("#orders [data-op=beach]"); s.submit(); s.submit()
	fight(s, "landing", [2])

def sea_battle(s):
	s.setup(players=2, seed=SEEDS["sea"], units={"hana": [0, "pololu"], "kohala": [1, "pololu"]}, waa=[[0, None, "m2", "koa maa pololu pololu pololu"], [1, None, "m3", "koa ihe pololu pololu"]])
	s.waa(0); s.click('#orders .chip[data-id="m3"]'); s.submit(); s.submit()
	fight(s, "sea", [1])

def duel(s):
	st = {"invaded": "free-attack", "navalStance": "engage", "casualtyOrder": ["pololu", "pikoi", "ihe", "koa", "maa", "lua", "alii"], "acceptChallenge": True, "honourDuel": True}
	s.setup(players=2, seed=SEEDS["duel"], standing=[{**st, "challenge": "alii"}, {**st, "challenge": "never"}], units={"wailuku": [0, "alii koa koa maa " + " ".join(["pololu"] * 6)], "honuaula": [1, "alii koa koa ihe pikoi pikoi " + " ".join(["pololu"] * 6)], "kaupo": [1, "pololu"]})
	order_land(s, "wailuku", "honuaula"); s.submit(); s.submit()
	fight(s, "duel", [2])

def standing(s):
	s.setup(round=2, units={"wailuku": [0, "alii koa"], "kohala": [1, "alii"]})
	s.g.set_viewport_size({"width": 1240, "height": 1500})
	s.g.evaluate("document.querySelector('details.standing').open = true"); s.g.wait_for_timeout(200)
	s.save("standing", sel="details.standing", pad=6, settle=200)

def makahiki(s):
	"a round played to the hiring screen: holding all of Maui, and climbing to mana 3"
	s.setup(players=2, mana=[2, 1], units={"wailuku": [0, "alii koa maa pololu pololu"], "lahaina": [0, "pololu"], "hamakua-maui": [0, "pololu"], "koolau-maui": [0, "pololu"], "hana": [0, "pololu pikoi"], "kaupo": [0, "pololu"], "honuaula": [0, "pololu pololu"], "kohala": [1, "alii pololu"], "hilo": [1, "pololu"]}, owner={"kona-lanai": 0, "koolau-lanai": 0})
	for _ in range(4):
		s.submit()
		while s.g.locator("[data-act=pb-end]").count(): s.click("[data-act=pb-end]")
	for _ in range(5): s.click('[data-act=hire][data-type=pololu][data-delta="1"]')
	for t in ("koa", "koa", "maa", "pikoi", "pikoi"): s.click(f'[data-act=hire][data-type={t}][data-delta="1"]')
	s.click("[data-act=place-rest]")
	s.g.set_viewport_size({"width": 1240, "height": 1500}); s.g.wait_for_timeout(300)
	s.save("makahiki", sel="#side .panel", pad=0, settle=200)
	s.g.set_viewport_size({"width": 1240, "height": 760})

def ground(s):
	s.setup(units={"waimea": [3, "alii lua pololu"], "lihue": [3, "pololu pololu"], "koloa": [3, "pololu"], "hanalei": [3, "pololu"], "kawaihau": [3, "pikoi"]}, owner={})
	s.g.evaluate("(() => { const s = structuredClone(aam.game); s.players[3].trainingGround = 'waimea'; s.players[3].mana = 7; aam.load(s); })()")
	s.look(90, 0, 270); s.mark(1, 146, 60)
	r = s.g.locator("#board").bounding_box()
	s.save("ground", clip=(r["x"] + 60, r["y"] + 40, r["width"] - 120, 500), settle=200)

SEEDS = {"land": 11, "landing": 9, "sea": 8, "duel": 3, "raid": 3, "marchon": 3, "twosides": 4, "gather": 3, "prize": 2}
SCENES = {"board": board, "setup": home, "march": march, "odds": odds, "voyage": voyage, "steps": steps, "raid": raid, "ferry": ferry, "marchon": marchon, "twosides": twosides, "gather": gather, "beached": prize, "prize": prizesea, "where": where, "consolidate": consolidate, "answers": answers, "fleet": fleet, "battle": land_battle, "landing": landing, "sea": sea_battle, "duel": duel, "standing": standing, "makahiki": makahiki, "ground": ground}

SEEDS.update((k, int(v)) for k, v in (a.split("=") for a in sys.argv[1:] if "=" in a))
os.makedirs(OUT, exist_ok=True)
with sync_playwright() as p:
	b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
	for name, scene in SCENES.items():
		if ONLY and name not in ONLY and not (name == "march" and "odds" in ONLY): continue
		if name != "odds":  # odds carries on from march
			g = b.new_page(viewport={"width": 1240, "height": 760}, device_scale_factor=2)
			g.set_default_timeout(6000)
			g.goto("http://localhost:5173/?players=4&seed=1")
			g.wait_for_timeout(900)
		scene(Shot(g))
	b.close()
