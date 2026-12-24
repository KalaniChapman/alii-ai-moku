// Static board data: moku, sea zones, adjacency, beaches.
// Generated from the Godot project's polygon data by tools/convert_board.py.

import boardJson from "../data/board.json";

export type RegionId = string;

export interface Beach {
	sea: RegionId;
	point: [number, number]; // SVG coordinates, used for drawing beached wa'a
}

export interface MokuRegion {
	id: RegionId;
	name: string;
	kind: "moku";
	island: string;
	income: number;
	adjacent: RegionId[];
	beaches: Beach[];
	coastalSeas: RegionId[];
	path: string;
	label: [number, number]; // inside point for labels and unit stacks
}

export interface SeaRegion {
	id: RegionId;
	name: string;
	kind: "sea";
	channel: boolean; // naval combat cannot happen in channels
	adjacent: RegionId[];
	path: string;
	label: [number, number];
	gates: Record<RegionId, [number, number]>; // middle of the border with each neighbouring sea zone
}

export type Region = MokuRegion | SeaRegion;

// Borders that can't be crossed (cliffs, mountains): drawn thick and black
export interface ImpassableBorder {
	between: [RegionId, RegionId];
	points: [number, number][];
}
export const IMPASSABLE: ImpassableBorder[] = (boardJson as unknown as { impassable: ImpassableBorder[] }).impassable;

export const REGIONS: Region[] = (boardJson as unknown as { regions: Region[] }).regions;
export const REGION_BY_ID: Record<RegionId, Region> = Object.fromEntries(REGIONS.map((r) => [r.id, r]));
export const MOKU: MokuRegion[] = REGIONS.filter((r): r is MokuRegion => r.kind === "moku");
export const SEAS: SeaRegion[] = REGIONS.filter((r): r is SeaRegion => r.kind === "sea");

// The 29 principal moku are dealt at setup; Ni'ihau and Kaho'olawe start empty
export const PRINCIPAL_MOKU: MokuRegion[] = MOKU.filter((m) => m.income === 3);

// Islands whose full control earns +1 mana per round (4.2 rules)
export const MAJOR_ISLANDS = ["Kauaʻi", "Oʻahu", "Maui", "Hawaiʻi"];

export function region(id: RegionId): Region {
	const r = REGION_BY_ID[id];
	if (!r) throw new Error(`Unknown region: ${id}`);
	return r;
}

export function moku(id: RegionId): MokuRegion {
	const r = region(id);
	if (r.kind !== "moku") throw new Error(`${id} is not a moku`);
	return r;
}

export function sea(id: RegionId): SeaRegion {
	const r = region(id);
	if (r.kind !== "sea") throw new Error(`${id} is not a sea zone`);
	return r;
}

// Planet Hawaiʻi: the sea wraps round the world through Kaʻapuni Honua Channel. It's one sea
// zone, drawn in two corners of the board: north-west of Kauaʻi, beside K1 and N1, and
// south-east of Hawaiʻi, beside H2 and H3. Waʻa in it are drawn in both corners. In other games
// it isn't there.
export const WRAP: RegionId = "kaapuni-honua";
export type Corner = "nw" | "se";
export interface PlanetLink {
	zone: RegionId;
	corner: Corner; // the corner of the channel beside it
	gate: [number, number]; // the middle of their border
}
export const PLANET_LINKS: PlanetLink[] = [
	{ zone: "k1", corner: "nw", gate: [122.7, 2.6] },
	{ zone: "n1", corner: "nw", gate: [43, 53.3] },
	{ zone: "h2", corner: "se", gate: [1608.2, 944.9] },
	{ zone: "h3", corner: "se", gate: [1495.4, 1041.9] },
];
// Each corner: where its name goes, where waʻa are drawn, and the board's corner point (for its arrow)
export const WRAP_CORNERS: Record<Corner, { label: [number, number]; waa: [number, number]; tip: [number, number] }> = {
	nw: { label: [62, -3], waa: [30, 24], tip: [-6.7, -13.8] },
	se: { label: [1590, 1042], waa: [1596, 1074], tip: [1655.4, 1106.2] },
};

const wrapRegion: SeaRegion = {
	id: WRAP,
	name: "Kaʻapuni Honua Channel",
	kind: "sea",
	channel: true,
	adjacent: [],
	path: "M -6.7 -13.8 L 153.4 -13.8 L 92.1 18.9 L -6 87.8 Z M 1655.4 912.2 L 1655.4 1106.2 L 1429.7 1106.2 L 1561 977.5 Z",
	label: WRAP_CORNERS.nw.label,
	gates: {},
};
REGIONS.push(wrapRegion);
REGION_BY_ID[WRAP] = wrapRegion;
SEAS.push(wrapRegion);

// The link between a sea zone and Kaʻapuni Honua Channel, if these two are linked
export function planetLink(a: RegionId, b: RegionId): PlanetLink | null {
	if (a === WRAP) return PLANET_LINKS.find((l) => l.zone === b) ?? null;
	if (b === WRAP) return PLANET_LINKS.find((l) => l.zone === a) ?? null;
	return null;
}

// Whether a game is played on Planet Hawaiʻi (fixed when the game is made)
export function isPlanet(state: { options?: { planet?: boolean } }): boolean {
	return state.options?.planet === true;
}

// Every region next to this one. On Planet Hawaiʻi, Kaʻapuni Honua Channel joins four sea zones.
export function neighbours(id: RegionId, planet: boolean): RegionId[] {
	if (id === WRAP) return planet ? PLANET_LINKS.map((l) => l.zone) : [];
	const out = region(id).adjacent;
	return planet && PLANET_LINKS.some((l) => l.zone === id) ? [...out, WRAP] : out;
}

export function isAdjacent(a: RegionId, b: RegionId, planet: boolean): boolean {
	return neighbours(a, planet).includes(b);
}

// Land neighbours of a moku. Impassable boundaries are already excluded from the adjacency data.
export function landNeighbours(id: RegionId): RegionId[] {
	return moku(id).adjacent.filter((n) => region(n).kind === "moku");
}

export function seaNeighbours(id: RegionId, planet: boolean): RegionId[] {
	return neighbours(id, planet).filter((n) => region(n).kind === "sea");
}

export function hasBeach(mokuId: RegionId, seaId: RegionId): boolean {
	return moku(mokuId).beaches.some((b) => b.sea === seaId);
}
