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
ONLY = set(sys.argv[1:])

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

def steps(s):
	"""The same two orders, step by step: Kalaniʻōpuʻu's units leave Hāna by waʻa as Kahekili marches in"""
	s.setup(units={"hana": [1, "alii koa pololu pololu"], "kaupo": [0, "koa pololu pololu"], "honuaula": [0, "pololu"], "wailuku": [0, "alii pololu"]}, owner={"koolau-maui": None, "hamakua-maui": 0}, waa=[[1, "hana", "m3"]], order=[0, 1, 2, 3])
	s.moku("kaupo"); s.click("#orders [data-act=pick-all]"); s.click('#orders .chip[data-id="hana"]')
	if s.g.locator("#orders [data-act=path-done]").count(): s.click("#orders [data-act=path-done]")
	s.submit(); s.waa(0); s.click("#orders [data-act=pick-all]"); s.click("#orders [data-act=waa-launch]"); s.submit(); s.submit(); s.submit()
	s.click("[data-act=pb-play]")
	frames = []
	for i in range(3):
		s.look(1085, 425, 240)
		r = s.g.locator("#board").bounding_box()
		s.g.wait_for_timeout(200)
		c = {"x": r["x"], "y": r["y"], "width": r["width"], "height": 690}
		frames.append(Image.open(io.BytesIO(s.g.screenshot(clip=c))).convert("RGB").resize((900, round(900 * 690 / r["width"])), Image.LANCZOS))
		if i < 2:
			s.click("[data-act=pb-next]"); s.g.wait_for_timeout(2600)
	for i, f in enumerate(frames):
		f.save(f"{OUT}/step{i}.webp", quality=84, method=6)
	print("steps", [l for l in s.g.evaluate("aam.playback.frames.map(f => f.label + ': ' + f.log.join('; '))")])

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

SEEDS = {"land": 11, "landing": 9, "sea": 8, "duel": 3}
SCENES = {"board": board, "setup": home, "march": march, "odds": odds, "voyage": voyage, "steps": steps, "fleet": fleet, "battle": land_battle, "landing": landing, "sea": sea_battle, "duel": duel, "standing": standing, "makahiki": makahiki, "ground": ground}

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
