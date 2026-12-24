// Draws the board as SVG: background map, moku/sea polygons, ownership, units and waʻa,
// plus optional overlays (planned routes, highlighted targets).
// Pure view: takes a GameState and returns DOM; holds no game logic.

import { smooth } from "./seaPath";
import background from "../data/background.json";
import { IMPASSABLE, PLANET_LINKS, WRAP, WRAP_CORNERS, REGIONS, REGION_BY_ID, isPlanet, type Corner, moku as mokuRegion, type Region, type RegionId } from "../engine/board";
import { UNIT_STATS, WAA_STATS, type UnitType, type WaaType } from "../engine/rules";
import { aliiCommandText } from "../engine/kauwela";
import type { GameState, Player, Unit, Waa, WaaId } from "../engine/types";

const SVG_NS = "http://www.w3.org/2000/svg";

// Where the background photo sits in board coordinates. Fitted to the island coastlines by
// tools/align_background.py; re-run it if the photo or the polygons change.
const IMG_X = background.x;
const IMG_Y = background.y;
const IMG_W = background.width;
const IMG_H = background.height;

// Island names, placed in open water clear of the sea zones (board coordinates).
// Niʻihau and Kahoʻolawe are left out: each is a single moku already labelled with the same name.
// Positions chosen by eye; edit freely.
const ISLAND_LABELS: [string, number, number][] = [
	["Kauaʻi", 217, 187],
	["Oʻahu", 785, 178],
	["Molokaʻi", 955, 279],
	["Lānaʻi", 856, 468],
	["Maui", 1290, 380],
	["Hawaiʻi", 1480, 600],
];

const UNIT_ORDER: UnitType[] = ["alii", "lua", "koa", "maa", "ihe", "pikoi", "pololu"];
const UNIT_ICON: Record<UnitType, string> = {
	alii: "alii", lua: "lua", koa: "koa", maa: "maa", ihe: "ihe", pikoi: "pikoi", pololu: "pololu",
};

const ICON_W = 9;
const ICON_H = 15;
const WAA_W = 28;
const WAA_H = 14;
// the double-hulled waʻa peleleu is drawn a little bigger
const PELELEU_W = 31;
const PELELEU_H = 17.5;
const TRAINING_W = 12;
const TRAINING_H = 9;

export function waaIcon(type: WaaType): string {
	return type === "peleleu" ? "peleleu" : "waa";
}

export interface Route {
	key?: string; // which order it belongs to, so the list can point to it
	points: [number, number][];
	colour: string;
	dashed?: boolean;
}

// A piece sliding from one point to another during replay
export interface Mover {
	icon: string; // unit icon name, or "waa" / "peleleu"
	colour: string;
	from: [number, number];
	to: [number, number];
	via?: [number, number][]; // the whole way there, when it isn't a straight line
	count: number;
	waa?: number; // how many waʻa are moving together
}

export function iconFor(type: UnitType): string {
	return UNIT_ICON[type];
}

export interface BoardViewOptions {
	onRegionClick?: (id: RegionId) => void;
	onWaaClick?: (ids: WaaId[]) => void; // every waʻa in the stack clicked
	onUnitClick?: (moku: RegionId, type: UnitType, owner: number) => void; // a unit picture in a moku clicked
	picked?: { moku: RegionId; types: Set<UnitType> }; // units picked to move, picked out on the map
	rally?: RegionId[]; // the planning player's rally points
	selected?: RegionId | null;
	selectedWaa?: WaaId | null;
	mine?: number | null; // the player giving orders: their waʻa are outlined as things to click
	targets?: Set<RegionId>; // regions to highlight as valid choices
	routes?: Route[]; // planned moves to draw as arrows
	planned?: Set<string>; // ids of units and waʻa drawn at a planned (not yet real) position
	movers?: Mover[]; // pieces to animate (replay)
	battles?: RegionId[]; // fighting this step (replay)
	marks?: RegionId[]; // places to ring (the recap)
	badges?: Map<RegionId, string>; // a numbered disc on a moku (a player's ranked list of moku)
	moveMs?: number;
	view?: ViewBox; // current zoom/pan; kept by the caller so it survives redraws
}

export interface ViewBox {
	x: number;
	y: number;
	w: number;
	h: number;
}

export function fullView(): ViewBox {
	return { x: IMG_X, y: IMG_Y, w: IMG_W, h: IMG_H };
}

// Reference points used for drawing and for routes
export function labelPoint(id: RegionId): [number, number] {
	return REGION_BY_ID[id].label;
}

export function beachPoint(mokuId: RegionId, seaId: RegionId): [number, number] {
	const b = mokuRegion(mokuId).beaches.find((x) => x.sea === seaId);
	if (!b) return labelPoint(mokuId);
	// drawn a little out to sea, clear of the units ashore
	const [lx, ly] = labelPoint(mokuId);
	const [x, y] = b.point;
	const d = Math.hypot(x - lx, y - ly) || 1;
	return [x + ((x - lx) / d) * 8, y + ((y - ly) / d) * 8];
}

// A player's waʻa in the same place are drawn as one stack. (Ones still to arrive, in a plan,
// are stacked apart from ones already there.)
export interface WaaStack {
	owner: number;
	planned: boolean;
	waa: Waa[];
	at: [number, number];
	echo?: boolean; // the second drawing of a stack in Kaʻapuni Honua Channel
}

const placeOf = (w: Waa) => (w.position.state === "beached" ? `${w.position.moku}:${w.position.sea}` : w.position.sea);

export function waaStacks(state: GameState, planned?: Set<string>): WaaStack[] {
	const places = new Map<string, Map<string, Waa[]>>();
	for (const w of Object.values(state.waa)) {
		const here = places.get(placeOf(w)) ?? new Map<string, Waa[]>();
		const who = `${w.owner}:${planned?.has(w.id) ? 1 : 0}`;
		here.set(who, [...(here.get(who) ?? []), w]);
		places.set(placeOf(w), here);
	}
	const out: WaaStack[] = [];
	for (const here of places.values()) {
		const keys = [...here.keys()].sort();
		keys.forEach((key, i) => {
			const waa = here.get(key)!;
			const p = waa[0].position;
			// side by side: at sea, under the zone's label
			const along = (i - (keys.length - 1) / 2) * (WAA_W + 12);
			if (p.state === "sea" && p.sea === WRAP) {
				// Kaʻapuni Honua Channel: drawn in both its corners
				for (const corner of ["nw", "se"] as const) {
					const [x, y] = WRAP_CORNERS[corner].waa;
					out.push({ owner: waa[0].owner, planned: key.endsWith(":1"), waa, at: [x + along, y], ...(corner === "se" ? { echo: true } : {}) });
				}
				return;
			}
			const [x, y] = p.state === "beached" ? beachPoint(p.moku, p.sea) : labelPoint(p.sea);
			out.push({ owner: waa[0].owner, planned: key.endsWith(":1"), waa, at: [x + along, p.state === "beached" ? y : y + 10] });
		});
	}
	return out;
}

// Where a waʻa is drawn. In Kaʻapuni Honua Channel, the corner nearest `from` (a sea zone) if given.
export function waaPoint(state: GameState, w: Waa, planned?: Set<string>, from?: RegionId): [number, number] {
	const stacks = waaStacks(state, planned).filter((s) => s.waa.some((x) => x.id === w.id));
	const se = from !== undefined && PLANET_LINKS.find((l) => l.zone === from)?.corner === "se";
	return (se ? stacks.find((s) => s.echo) : stacks[0])?.at ?? stacks[0]?.at ?? labelPoint(w.position.sea);
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
	const e = document.createElementNS(SVG_NS, tag);
	for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
	return e;
}

export function renderBoard(state: GameState, opts: BoardViewOptions = {}): SVGSVGElement {
	const view = opts.view ?? fullView();
	const svg = el("svg", {
		viewBox: `${view.x} ${view.y} ${view.w} ${view.h}`,
		class: "board",
	});
	enablePanZoom(svg, view);

	// Icon masks: the unit PNGs are black glyphs on transparency; masking a coloured rect
	// with them tints each unit in its owner's colour.
	const defs = el("defs");
	for (const icon of new Set(Object.values(UNIT_ICON)).add("waa").add("peleleu").add("training")) {
		const mask = el("mask", { id: `icon-${icon}`, maskContentUnits: "objectBoundingBox", style: "mask-type:alpha" });
		mask.appendChild(el("image", { href: `units/${icon}.png`, x: 0, y: 0, width: 1, height: 1, preserveAspectRatio: "xMidYMid meet" }));
		defs.appendChild(mask);
	}
	svg.appendChild(defs);

	svg.appendChild(el("image", { href: "map.jpg", x: IMG_X, y: IMG_Y, width: IMG_W, height: IMG_H, preserveAspectRatio: "none" }));

	const playerById = new Map(state.players.map((p) => [p.id, p]));
	const regionLayer = el("g", { class: "regions" });
	const labelLayer = el("g", { class: "labels" });
	const planet = isPlanet(state);
	for (const r of REGIONS) {
		if (r.id === WRAP && !planet) continue; // only on Planet Hawaiʻi
		regionLayer.appendChild(regionShape(r, state, playerById, opts));
		if (r.id !== WRAP) labelLayer.appendChild(regionLabel(r)); // its two names are drawn with the arrows
	}
	// Draw highlighted and selected outlines last so neighbouring regions don't cover them
	for (const p of regionLayer.querySelectorAll(".target")) regionLayer.appendChild(p);
	const sel = regionLayer.querySelector(".selected");
	if (sel) regionLayer.appendChild(sel);
	svg.appendChild(regionLayer);
	const cliffs = el("g", { class: "impassable" });
	for (const b of IMPASSABLE) {
		const d = b.points.map(([x, y], i) => `${i ? "L" : "M"} ${x} ${y}`).join(" ");
		cliffs.appendChild(el("path", { d, class: "cliff" }));
		const p = el("path", { d, class: "cliff-hit" });
		const t = el("title");
		t.textContent = `Impassable: ${REGION_BY_ID[b.between[0]].name} and ${REGION_BY_ID[b.between[1]].name} can't be crossed between by land`;
		p.appendChild(t);
		cliffs.appendChild(p);
	}
	svg.appendChild(cliffs);
	svg.appendChild(labelLayer);
	const islandLayer = el("g", { class: "island-labels" });
	for (const [name, x, y] of ISLAND_LABELS) {
		const t = el("text", { x, y, class: "island" });
		t.textContent = name;
		islandLayer.appendChild(t);
	}
	svg.appendChild(islandLayer);
	if (planet) svg.appendChild(planetLayer());
	if (opts.rally?.length) {
		const flags = el("g", { class: "rally" });
		for (const m of opts.rally) {
			const [x, y] = REGION_BY_ID[m].label;
			const t = el("text", { x: x + 14, y: y - ICON_H - 2, class: "rally-flag" });
			t.textContent = "⚑";
			const title = el("title");
			title.textContent = `Rally point for ${(REGION_BY_ID[m] as { island?: string }).island}`;
			t.appendChild(title);
			flags.appendChild(t);
		}
		svg.appendChild(flags);
	}
	svg.appendChild(trainingGroundLayer(state, opts));
	svg.appendChild(unitLayer(state, playerById, opts));
	svg.appendChild(waaLayer(state, playerById, opts));
	if (opts.routes?.length) svg.appendChild(routeLayer(opts.routes));
	if (opts.battles?.length) {
		const layer = el("g", { class: "battles" });
		for (const id of opts.battles) {
			const [x, y] = labelPoint(id);
			layer.appendChild(el("circle", { cx: x, cy: y, r: 22, class: "battle-ring" }));
			const t = el("text", { x, y: y + 7, class: "battle-mark" });
			t.textContent = "⚔";
			layer.appendChild(t);
		}
		svg.appendChild(layer);
	}
	if (opts.marks?.length) {
		const layer = el("g", { class: "battles" });
		for (const id of opts.marks) {
			const [x, y] = labelPoint(id);
			layer.appendChild(el("circle", { cx: x, cy: y, r: 26, class: "mark-ring" }));
		}
		svg.appendChild(layer);
	}
	if (opts.badges?.size) {
		const layer = el("g", { class: "badges" });
		for (const [id, text] of opts.badges) {
			const [x, y] = labelPoint(id);
			layer.appendChild(el("circle", { cx: x, cy: y + 4, r: 11, class: "badge-disc" }));
			const t = el("text", { x, y: y + 8.5, class: "badge-text" });
			t.textContent = text;
			layer.appendChild(t);
		}
		svg.appendChild(layer);
	}
	if (opts.movers?.length) {
		const layer = el("g", { class: "movers" });
		for (const m of opts.movers) {
			const isWaa = m.icon === "waa" || m.icon === "peleleu";
			const w = m.icon === "peleleu" ? PELELEU_W : isWaa ? WAA_W : ICON_W;
			const h = m.icon === "peleleu" ? PELELEU_H : isWaa ? WAA_H : ICON_H;
			const icon = unitIcon(m.icon, m.colour, m.from[0] - w / 2, m.from[1] - h / 2, w, h, m.count, "");
			if ((m.waa ?? 1) > 1) icon.appendChild(stackBadge(m.from[0] - w / 2, m.from[1] - h / 2, m.waa!));
			layer.appendChild(icon);
			if (m.via) icon.dataset.via = JSON.stringify(m.via);
			const dx = m.to[0] - m.from[0];
			const dy = m.to[1] - m.from[1];
			// Started once the element is in the document (see startMovers)
			icon.dataset.dx = String(dx);
			icon.dataset.dy = String(dy);
		}
		svg.appendChild(layer);
	}
	return svg;
}

function regionShape(r: Region, state: GameState, players: Map<number, Player>, opts: BoardViewOptions): SVGPathElement {
	const path = el("path", { d: r.path, class: `region ${r.kind}`, "data-id": r.id });
	if (r.kind === "moku") {
		const owner = state.owner[r.id];
		const colour = owner === null || owner === undefined ? null : players.get(owner)?.colour;
		path.style.fill = colour ?? "transparent";
		path.classList.toggle("owned", colour !== null);
	}
	if (opts.targets?.has(r.id)) path.classList.add("target");
	if (opts.selected === r.id) path.classList.add("selected");
	const title = el("title");
	title.textContent = r.name;
	path.appendChild(title);
	if (opts.onRegionClick) path.addEventListener("click", () => opts.onRegionClick!(r.id));
	return path;
}

// Lua training grounds: the training-ground sprite in the owner's colour, just left of the
// moku's name (which sits above its unit stack)
function trainingGroundLayer(state: GameState, opts: BoardViewOptions): SVGGElement {
	const layer = el("g", { class: "training-grounds" });
	for (const p of state.players) {
		if (!p.trainingGround || p.eliminated) continue;
		const [lx, ly] = labelPoint(p.trainingGround);
		const name = mokuRegion(p.trainingGround).name.replace(/, .*/, "");
		const x = lx - name.length * 1.9 - TRAINING_W - 3;
		const y = ly - ICON_H - TRAINING_H + 0.5;
		const g = unitIcon("training", p.colour, x, y, TRAINING_W, TRAINING_H, 0, `${p.name}'s lua training ground (+1 lua each Makahiki)`);
		g.classList.add("training-ground");
		if (opts.planned?.has(`tg:${p.id}`)) g.classList.add("planned");
		layer.appendChild(g);
	}
	return layer;
}

function regionLabel(r: Region): SVGTextElement {
	const t = el("text", {
		x: r.label[0],
		y: r.kind === "moku" ? r.label[1] - ICON_H : r.label[1],
		class: `label ${r.kind}`,
	});
	t.textContent = r.kind === "sea" && !("channel" in r && r.channel) ? r.name : r.name.replace(/, .*/, "");
	return t;
}

// One icon per unit type per owner in each moku, with a count when more than one
function unitLayer(state: GameState, players: Map<number, Player>, opts: BoardViewOptions): SVGGElement {
	const layer = el("g", { class: "units" });
	const byMoku = new Map<RegionId, Unit[]>();
	for (const u of Object.values(state.units)) {
		if (u.location.at !== "moku") continue;
		const list = byMoku.get(u.location.moku) ?? [];
		list.push(u);
		byMoku.set(u.location.moku, list);
	}
	for (const [mokuId, units] of byMoku) {
		const r = REGION_BY_ID[mokuId];
		// Units already here first, then units planned to arrive (drawn faded)
		const groups = new Map<string, Unit[]>();
		for (const u of units) {
			const key = `${opts.planned?.has(u.id) ? 1 : 0}:${u.owner}:${u.type}`;
			groups.set(key, [...(groups.get(key) ?? []), u]);
		}
		const keys = [...groups.keys()].sort((a, b) => {
			const [pa, oa, ta] = a.split(":");
			const [pb, ob, tb] = b.split(":");
			return Number(pa) - Number(pb) || Number(oa) - Number(ob) || UNIT_ORDER.indexOf(ta as UnitType) - UNIT_ORDER.indexOf(tb as UnitType);
		});
		const perRow = 4;
		const rows = Math.ceil(keys.length / perRow);
		const stack = el("g", { class: "stack" });
		keys.forEach((key, i) => {
			const group = groups.get(key)!;
			const { owner, type } = group[0];
			const row = Math.floor(i / perRow);
			const inRow = Math.min(perRow, keys.length - row * perRow);
			const col = i % perRow;
			const x = r.label[0] - (inRow * (ICON_W + 3)) / 2 + col * (ICON_W + 3);
			const y = r.label[1] - (rows * (ICON_H + 2)) / 2 + row * (ICON_H + 2) + 4;
			const planned = key.startsWith("1:");
			const p = players.get(owner)!;
			// the aliʻi: what its mana lets it do
			const command = type === "alii" ? `\nMana ${p.mana}: ${aliiCommandText(p.mana)}` : "";
			const icon = unitIcon(UNIT_ICON[type], p.colour, x, y, ICON_W, ICON_H, group.length, `${UNIT_STATS[type].name} ×${group.length} (${p.name})${planned ? " — planned to arrive" : ""}${command}`);
			if (planned) icon.classList.add("planned");
			else if (opts.picked?.moku === mokuId && opts.picked.types.has(type) && owner === opts.mine) icon.classList.add("picked");
			if (opts.onUnitClick && !planned) {
				icon.addEventListener("click", (e) => {
					e.stopPropagation();
					opts.onUnitClick!(mokuId, type, owner);
				});
			}
			stack.appendChild(icon);
		});
		// the counts go on top, so the next icon along doesn't cover them
		stack.append(...stack.querySelectorAll(".unit:not(.planned) > .count"));
		// Clicking a stack is the same as clicking its moku
		if (opts.onRegionClick) stack.addEventListener("click", () => opts.onRegionClick!(mokuId));
		layer.appendChild(stack);
	}
	return layer;
}

const UNIT_LIST = (units: Unit[]): string =>
	UNIT_ORDER.map((t) => [t, units.filter((u) => u.type === t).length] as const).filter(([, n]) => n).map(([t, n]) => `${UNIT_STATS[t].name}${n > 1 ? ` ×${n}` : ""}`).join(", ");

// One picture for each stack: how many waʻa at the top left (if more than one), how many
// units are aboard them at the bottom right
function waaLayer(state: GameState, players: Map<number, Player>, opts: BoardViewOptions): SVGGElement {
	const layer = el("g", { class: "waa" });
	const crews = new Map<string, Unit[]>();
	for (const u of Object.values(state.units)) if (u.location.at === "waa") crews.set(u.location.waa, [...(crews.get(u.location.waa) ?? []), u]);
	for (const stack of waaStacks(state, opts.planned)) {
		const [x, y] = stack.at;
		const p = players.get(stack.owner)!;
		const aboard = (w: Waa) => crews.get(w.id) ?? [];
		const line = (w: Waa) => `${w.name ? `${w.name}${w.type === "peleleu" ? " (peleleu)" : ""}: ` : ""}${aboard(w).length}/${WAA_STATS[w.type].capacity} aboard${aboard(w).length && w.name ? ` (${UNIT_LIST(aboard(w))})` : ""}`;
		const note = stack.planned ? " — planned position" : "";
		const several = stack.waa.length > 1;
		const tip = several ? `${p.name}: ${stack.waa.length} waʻa${note}\n${stack.waa.map((w) => `• ${line(w)}`).join("\n")}${opts.onWaaClick ? "\nClick to choose one" : ""}` : `${p.name}'s waʻa${note}\n${line(stack.waa[0])}`;
		const big = stack.waa.some((w) => w.type === "peleleu");
		const [iw, ih] = big ? [PELELEU_W, PELELEU_H] : [WAA_W, WAA_H];
		const g = unitIcon(big ? "peleleu" : "waa", p.colour, x - iw / 2, y - ih / 2, iw, ih, stack.waa.reduce((n, w) => n + aboard(w).length, 0), tip, true);
		g.dataset.waa = stack.waa.map((w) => w.id).join(" ");
		if (several) g.appendChild(stackBadge(x - iw / 2, y - ih / 2, stack.waa.length));
		if (stack.waa.some((w) => w.id === opts.selectedWaa)) g.classList.add("selected");
		if (stack.planned) g.classList.add("planned");
		if (opts.onWaaClick) {
			g.classList.add("clickable");
			if (opts.mine === stack.owner) g.classList.add("mine");
			// a bigger area to click than the picture
			g.prepend(el("rect", { x: x - iw / 2 - 5, y: y - ih / 2 - 5, width: iw + 10, height: ih + 10, class: "hit" }));
			g.addEventListener("click", (e) => {
				e.stopPropagation();
				opts.onWaaClick!(stack.waa.map((w) => w.id));
			});
		}
		layer.appendChild(g);
	}
	layer.append(...layer.querySelectorAll(".unit:not(.planned) > .count")); // on top, clear of the next stack along
	return layer;
}

// How many waʻa are in a stack: a white disc, so it isn't taken for the units aboard
function stackBadge(x: number, y: number, n: number): SVGGElement {
	const g = el("g", { class: "waa-count" });
	g.appendChild(el("circle", { cx: x, cy: y, r: 5 }));
	const t = el("text", { x, y: y + 2.3 });
	t.textContent = String(n);
	g.appendChild(t);
	return g;
}

// Planet Hawaiʻi: Kaʻapuni Honua Channel is in two corners of the board. Each corner gets the
// channel's name and an arrow pointing off the board, round the world to the other corner.
function planetLayer(): SVGGElement {
	const layer = el("g", { class: "planet" });
	const name = REGION_BY_ID[WRAP].name;
	for (const [corner, c] of Object.entries(WRAP_CORNERS) as [Corner, (typeof WRAP_CORNERS)[Corner]][]) {
		// in two lines, to fit the corner
		for (const [i, part] of [name.replace(/ Channel$/, ""), "Channel"].entries()) {
			const t = el("text", { x: c.label[0], y: c.label[1] + i * 10, class: "label sea" });
			t.textContent = part;
			layer.appendChild(t);
		}
		// out of the corner, diagonally
		const [dx, dy] = corner === "nw" ? [-1, -1] : [1, 1];
		const [x, y] = [c.tip[0] - dx * 4, c.tip[1] - dy * 4];
		const k = 0.7071;
		const g = el("g");
		g.appendChild(el("path", { d: `M ${x - dx * 20} ${y - dy * 20} L ${x - dx * 7} ${y - dy * 7} M ${x} ${y} L ${x - dx * 12 + k * 6 * dy} ${y - dy * 12 - k * 6 * dx} L ${x - dx * 12 - k * 6 * dy} ${y - dy * 12 + k * 6 * dx} Z`, class: "planet-arrow" }));
		const title = el("title");
		title.textContent = `${name} goes round the world: this corner and the one ${corner === "nw" ? "beyond Hawaiʻi" : "beyond Kauaʻi"} are the same channel`;
		g.appendChild(title);
		layer.appendChild(g);
	}
	return layer;
}

// A route is drawn in pieces where it goes off one edge of the board and on at another
function pieces(points: [number, number][]): [number, number][][] {
	const out: [number, number][][] = [[]];
	for (const p of points) {
		if (Number.isNaN(p[0])) out.push([]);
		else out[out.length - 1].push(p);
	}
	return out.filter((x) => x.length >= 2);
}

function routeLayer(routes: Route[]): SVGGElement {
	const layer = el("g", { class: "routes" });
	// One arrowhead marker per colour (context-stroke isn't supported everywhere)
	const colours = [...new Set(routes.map((r) => r.colour))];
	for (const c of colours) {
		const marker = el("marker", { id: `arrow-${c.replace("#", "")}`, viewBox: "0 0 10 10", refX: 6, refY: 5, markerWidth: 9, markerHeight: 9, markerUnits: "userSpaceOnUse", orient: "auto" });
		marker.appendChild(el("path", { d: "M 0 0 L 10 5 L 0 10 z", fill: c }));
		layer.appendChild(marker);
	}
	for (const r of routes) {
		for (const points of pieces(r.points)) {
			const d = r.dashed ? smooth(points) : points.map(([x, y], i) => `${i ? "L" : "M"} ${x} ${y}`).join(" ");
			const shadow = el("path", { d, class: "route-shadow" });
			if (r.key) shadow.dataset.route = r.key;
			layer.appendChild(shadow);
			const path = el("path", { d, class: "route", stroke: r.colour, "marker-end": `url(#arrow-${r.colour.replace("#", "")})` });
			if (r.key) path.dataset.route = r.key;
			if (r.dashed) path.setAttribute("stroke-dasharray", "4 3");
			layer.appendChild(path);
		}
	}
	return layer;
}

function unitIcon(icon: string, colour: string, x: number, y: number, w: number, h: number, count: number, tip: string, alwaysCount = false): SVGGElement {
	const g = el("g", { class: "unit" });
	g.appendChild(el("rect", { x: x - 0.8, y: y - 0.8, width: w + 1.6, height: h + 1.6, rx: 1.5, class: "unit-bg" }));
	g.appendChild(el("rect", { x, y, width: w, height: h, fill: colour, mask: `url(#icon-${icon})` }));
	if (count > 1 || (alwaysCount && count > 0)) {
		const t = el("text", { x: x + w + 0.5, y: y + h, class: "count" });
		t.textContent = String(count);
		g.appendChild(t);
	}
	const title = el("title");
	title.textContent = tip;
	g.appendChild(title);
	return g;
}

// Slide replay movers to their destinations; call after the board is in the document
export function startMovers(svg: Element, ms: number): void {
	for (const icon of svg.querySelectorAll<SVGGElement>(".movers .unit")) {
		const dx = Number(icon.dataset.dx);
		const dy = Number(icon.dataset.dy);
		if (icon.dataset.via) {
			// null marks where it goes off one edge of the board and comes on at another (Planet Hawaiʻi)
			const raw = JSON.parse(icon.dataset.via) as ([number, number] | null)[];
			const pts: [number, number][] = [];
			const jumps = new Set<number>(); // a point reached by jumping, not by sailing
			for (const p of raw) {
				if (p) pts.push(p);
				else jumps.add(pts.length);
			}
			const GAP = 40; // the time it's out of sight, as a distance sailed
			const gone = [0];
			for (let i = 1; i < pts.length; i++) gone.push(gone[i - 1] + (jumps.has(i) ? GAP : Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])));
			const all = gone[gone.length - 1] || 1;
			const frames: Keyframe[] = [];
			pts.forEach(([x, y], i) => {
				const at = { offset: gone[i] / all, transform: `translate(${x - pts[0][0]}px, ${y - pts[0][1]}px)` };
				if (jumps.has(i + 1)) frames.push({ ...at, opacity: 1 }, { offset: Math.min(1, (gone[i] + GAP * 0.1) / all), transform: at.transform, opacity: 0 });
				else if (jumps.has(i)) frames.push({ offset: Math.max(0, (gone[i] - GAP * 0.1) / all), transform: at.transform, opacity: 0 }, { ...at, opacity: 1 });
				else frames.push({ ...at, opacity: 1 });
			});
			icon.animate(frames, { duration: ms, easing: "ease-in-out", fill: "forwards" });
			continue;
		}
		icon.animate([{ transform: "translate(0px, 0px)" }, { transform: `translate(${dx}px, ${dy}px)` }], {
			duration: ms,
			easing: "ease-in-out",
			fill: "forwards",
		});
	}
}

// Mouse wheel zooms around the cursor; dragging pans. Mutates `view` in place.
function enablePanZoom(svg: SVGSVGElement, view: ViewBox): void {
	const apply = () => svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
	const toBoard = (clientX: number, clientY: number) => {
		const pt = svg.createSVGPoint();
		pt.x = clientX;
		pt.y = clientY;
		return pt.matrixTransform(svg.getScreenCTM()!.inverse());
	};
	svg.addEventListener("wheel", (e) => {
		e.preventDefault();
		const before = toBoard(e.clientX, e.clientY);
		const factor = Math.exp(e.deltaY * 0.0015);
		const full = fullView();
		const w = Math.min(full.w, Math.max(full.w / 12, view.w * factor));
		const k = w / view.w;
		view.x = before.x - (before.x - view.x) * k;
		view.y = before.y - (before.y - view.y) * k;
		view.w = w;
		view.h = view.h * k;
		apply();
	}, { passive: false });

	let drag: { x: number; y: number; moved: boolean } | null = null;
	svg.addEventListener("pointerdown", (e) => {
		drag = { x: e.clientX, y: e.clientY, moved: false };
	});
	svg.addEventListener("pointermove", (e) => {
		if (!drag || (e.buttons & 1) === 0) return;
		const a = toBoard(drag.x, drag.y);
		const b = toBoard(e.clientX, e.clientY);
		if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3) drag.moved = true;
		if (!drag.moved) return;
		view.x -= b.x - a.x;
		view.y -= b.y - a.y;
		drag.x = e.clientX;
		drag.y = e.clientY;
		apply();
	});
	// Swallow the click that ends a drag so it doesn't select a region
	svg.addEventListener("click", (e) => {
		if (drag?.moved) e.stopPropagation();
		drag = null;
	}, true);
}
