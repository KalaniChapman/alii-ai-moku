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

// Planet Hawaiʻi: the sea wraps round the world from one end of the chain to the other, through
// Kahiki Channel. It's drawn as an inset in the open sea at the lower left. Each link joins one
// sea zone at an outer edge of the board to a door on the channel's border; `out` and `doorOut`
// are the ways they point (for the arrows on the map). In other games the channel isn't there.
export type Direction = "up" | "down" | "left" | "right";
export const KAHIKI: RegionId = "kahiki-channel";
export interface PlanetLink {
	zone: RegionId;
	edge: [number, number];
	out: Direction;
	door: [number, number];
	doorOut: Direction;
}
export const PLANET_LINKS: PlanetLink[] = [
	{ zone: "k1", edge: [222, -13.8], out: "up", door: [130, 820], doorOut: "up" },
	{ zone: "n1", edge: [-6.4, 138], out: "left", door: [40, 900], doorOut: "left" },
	{ zone: "h2", edge: [1655.2, 850], out: "right", door: [380, 900], doorOut: "right" },
	{ zone: "h3", edge: [1388, 1106.2], out: "down", door: [290, 1060], doorOut: "down" },
];

const kahikiRegion: SeaRegion = {
	id: KAHIKI,
	name: "Kahiki Channel",
	kind: "sea",
	channel: true,
	adjacent: [],
	path: "M 60 820 L 360 820 L 380 840 L 380 1040 L 360 1060 L 60 1060 L 40 1040 L 40 840 Z",
	label: [210, 925],
	gates: {},
};
REGIONS.push(kahikiRegion);
REGION_BY_ID[KAHIKI] = kahikiRegion;
SEAS.push(kahikiRegion);

// The link between a sea zone and Kahiki Channel, if these two are linked
export function planetLink(a: RegionId, b: RegionId): PlanetLink | null {
	if (a === KAHIKI) return PLANET_LINKS.find((l) => l.zone === b) ?? null;
	if (b === KAHIKI) return PLANET_LINKS.find((l) => l.zone === a) ?? null;
	return null;
}

// Whether a game is played on Planet Hawaiʻi (fixed when the game is made)
export function isPlanet(state: { options?: { planet?: boolean } }): boolean {
	return state.options?.planet === true;
}

// Every region next to this one. On Planet Hawaiʻi, Kahiki Channel joins four sea zones.
export function neighbours(id: RegionId, planet: boolean): RegionId[] {
	if (id === KAHIKI) return planet ? PLANET_LINKS.map((l) => l.zone) : [];
	const out = region(id).adjacent;
	return planet && PLANET_LINKS.some((l) => l.zone === id) ? [...out, KAHIKI] : out;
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
