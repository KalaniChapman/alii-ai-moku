// Ways round the islands for lines and pieces on the map. The board is laid over a fine
// grid; each cell knows which region it's in, and the shortest way over water is found from
// cell to cell, then pulled straight wherever nothing is in between.

import { REGIONS, type RegionId } from "../engine/board";

type Point = [number, number];
const CELL = 5;
const LAND = -1; // not a sea zone: land, or off the board

interface Grid {
	x0: number;
	y0: number;
	w: number;
	h: number;
	zone: Int16Array; // the sea zone (an index into REGIONS) in each cell, or LAND
	shore: Uint8Array; // water right beside land: passable, but better kept clear of
}

// The corners of a region's outline (its path uses only straight lines)
function polygon(path: string): Point[] {
	const out: Point[] = [];
	let x = 0;
	let y = 0;
	for (const [, command, args] of path.matchAll(/([MLHVZ])([^MLHVZ]*)/gi)) {
		const n = (args.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) ?? []).map(Number);
		const relative = command === command.toLowerCase();
		const kind = command.toUpperCase();
		for (let i = 0; i < n.length; i += kind === "H" || kind === "V" ? 1 : 2) {
			if (kind === "H") x = n[i] + (relative ? x : 0);
			else if (kind === "V") y = n[i] + (relative ? y : 0);
			else {
				x = n[i] + (relative ? x : 0);
				y = n[i + 1] + (relative ? y : 0);
			}
			out.push([x, y]);
		}
	}
	return out;
}

function inside(poly: Point[], x: number, y: number): boolean {
	let hit = false;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const [xi, yi] = poly[i];
		const [xj, yj] = poly[j];
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
	}
	return hit;
}

let made: Grid | null = null;
function grid(): Grid {
	if (made) return made;
	// one shape for each part of a region's outline (Kaʻapuni Honua Channel has two, in two corners)
	const shapes = REGIONS.flatMap((r, i) => r.path.split(/(?=[Mm])/).filter((part) => part.trim()).map((part) => {
		const poly = polygon(part);
		const xs = poly.map((p) => p[0]);
		const ys = poly.map((p) => p[1]);
		return { i, sea: r.kind === "sea", poly, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
	}));
	const x0 = Math.min(...shapes.map((s) => s.x0));
	const y0 = Math.min(...shapes.map((s) => s.y0));
	const w = Math.ceil((Math.max(...shapes.map((s) => s.x1)) - x0) / CELL);
	const h = Math.ceil((Math.max(...shapes.map((s) => s.y1)) - y0) / CELL);
	const zone = new Int16Array(w * h).fill(LAND);
	// sea first, then land over it
	for (const s of shapes.slice().sort((a, b) => Number(b.sea) - Number(a.sea))) {
		for (let cy = Math.max(0, Math.floor((s.y0 - y0) / CELL)); cy < Math.min(h, (s.y1 - y0) / CELL + 1); cy++) {
			for (let cx = Math.max(0, Math.floor((s.x0 - x0) / CELL)); cx < Math.min(w, (s.x1 - x0) / CELL + 1); cx++) {
				if (inside(s.poly, x0 + (cx + 0.5) * CELL, y0 + (cy + 0.5) * CELL)) zone[cy * w + cx] = s.sea ? s.i : LAND;
			}
		}
	}
	const shore = new Uint8Array(w * h);
	const land = new Uint8Array(w * h);
	for (const s of shapes.filter((x) => !x.sea)) {
		for (let cy = Math.max(0, Math.floor((s.y0 - y0) / CELL)); cy < Math.min(h, (s.y1 - y0) / CELL + 1); cy++) {
			for (let cx = Math.max(0, Math.floor((s.x0 - x0) / CELL)); cx < Math.min(w, (s.x1 - x0) / CELL + 1); cx++) if (inside(s.poly, x0 + (cx + 0.5) * CELL, y0 + (cy + 0.5) * CELL)) land[cy * w + cx] = 1;
		}
	}
	for (let cy = 0; cy < h; cy++) for (let cx = 0; cx < w; cx++) {
		for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
			const nx = cx + dx;
			const ny = cy + dy;
			if (nx >= 0 && ny >= 0 && nx < w && ny < h && land[ny * w + nx]) shore[cy * w + cx] = 1;
		}
	}
	return (made = { x0, y0, w, h, zone, shore });
}

const cost = (g: Grid, c: number, zones: Set<number>): number => {
	if (g.zone[c] === LAND) return 60; // only to get off a beach drawn on the coast
	return (zones.has(g.zone[c]) ? 1 : 8) + (g.shore[c] ? 1.5 : 0);
};

// Is the straight line clear? (Only over cells as good as the worst at its ends.)
function clear(g: Grid, a: Point, b: Point, zones: Set<number>): boolean {
	const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (CELL / 2));
	for (let i = 1; i < steps; i++) {
		const x = a[0] + ((b[0] - a[0]) * i) / steps;
		const y = a[1] + ((b[1] - a[1]) * i) / steps;
		const c = cell(g, [x, y]);
		if (cost(g, c, zones) > 1) return false;
	}
	return true;
}

const cell = (g: Grid, [x, y]: Point): number => {
	const cx = Math.max(0, Math.min(g.w - 1, Math.floor((x - g.x0) / CELL)));
	const cy = Math.max(0, Math.min(g.h - 1, Math.floor((y - g.y0) / CELL)));
	return cy * g.w + cx;
};

const known = new Map<string, Point[]>();

// The way over water from one point to another, through the sea zones named
export function seaPath(from: Point, to: Point, through: RegionId[]): Point[] {
	const key = `${from}|${to}|${through}`;
	const before = known.get(key);
	if (before) return before;
	const g = grid();
	const zones = new Set(through.map((id) => REGIONS.findIndex((r) => r.id === id)));
	const path = clear(g, from, to, zones) ? [from, to] : search(g, from, to, zones);
	if (known.size > 500) known.clear();
	known.set(key, path);
	return path;
}

function search(g: Grid, from: Point, to: Point, zones: Set<number>): Point[] {
	const start = cell(g, from);
	const goal = cell(g, to);
	const gx = goal % g.w;
	const gy = Math.floor(goal / g.w);
	const far = (c: number) => Math.hypot((c % g.w) - gx, Math.floor(c / g.w) - gy);
	const best = new Float64Array(g.w * g.h).fill(Infinity);
	const came = new Int32Array(g.w * g.h).fill(-1);
	best[start] = 0;
	const heap: [number, number][] = [[far(start), start]];
	const push = (x: [number, number]) => {
		heap.push(x);
		for (let i = heap.length - 1; i > 0; ) {
			const p = (i - 1) >> 1;
			if (heap[p][0] <= heap[i][0]) break;
			[heap[p], heap[i]] = [heap[i], heap[p]];
			i = p;
		}
	};
	const pop = (): [number, number] => {
		const top = heap[0];
		const last = heap.pop()!;
		if (heap.length) {
			heap[0] = last;
			for (let i = 0; ; ) {
				const l = 2 * i + 1;
				const m = [i, l, l + 1].filter((k) => k < heap.length).sort((a, b) => heap[a][0] - heap[b][0])[0];
				if (m === i) break;
				[heap[m], heap[i]] = [heap[i], heap[m]];
				i = m;
			}
		}
		return top;
	};
	while (heap.length) {
		const [f, c] = pop();
		if (c === goal) break;
		if (f > best[c] + far(c) + 1e-9) continue;
		const cx = c % g.w;
		const cy = Math.floor(c / g.w);
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const nx = cx + dx;
			const ny = cy + dy;
			if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
			const n = ny * g.w + nx;
			const d = best[c] + Math.hypot(dx, dy) * cost(g, n, zones);
			if (d >= best[n]) continue;
			best[n] = d;
			came[n] = c;
			push([d + far(n), n]);
		}
	}
	const cells: Point[] = [to];
	for (let c = came[goal]; c !== -1 && c !== start; c = came[c]) cells.push([g.x0 + ((c % g.w) + 0.5) * CELL, g.y0 + (Math.floor(c / g.w) + 0.5) * CELL]);
	cells.push(from);
	cells.reverse();
	// pull it straight: from each corner, on to the furthest point in plain sight
	const out: Point[] = [from];
	for (let i = 0; i < cells.length - 1; ) {
		let j = cells.length - 1;
		while (j > i + 1 && !clear(g, cells[i], cells[j], zones)) j--;
		out.push(cells[j]);
		i = j;
	}
	return out;
}

// Is this point over land? (For the tests.)
export function overLand([x, y]: Point): boolean {
	return REGIONS.some((r) => r.kind === "moku" && inside(polygon(r.path), x, y));
}

// A line through the points with its corners rounded off, as an SVG path
export function smooth(points: Point[], radius = 9): string {
	let d = `M ${points[0][0]} ${points[0][1]}`;
	for (let i = 1; i < points.length - 1; i++) {
		const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
		const near = (p: Point): Point => {
			const len = Math.hypot(p[0] - b[0], p[1] - b[1]) || 1;
			const k = Math.min(radius, len / 2) / len;
			return [b[0] + (p[0] - b[0]) * k, b[1] + (p[1] - b[1]) * k];
		};
		const [p, q] = [near(a), near(c)];
		d += ` L ${p[0].toFixed(1)} ${p[1].toFixed(1)} Q ${b[0].toFixed(1)} ${b[1].toFixed(1)} ${q[0].toFixed(1)} ${q[1].toFixed(1)}`;
	}
	const end = points[points.length - 1];
	return `${d} L ${end[0]} ${end[1]}`;
}
