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

export function isAdjacent(a: RegionId, b: RegionId): boolean {
	return region(a).adjacent.includes(b);
}

// Land neighbours of a moku. Impassable boundaries are already excluded from the adjacency data.
export function landNeighbours(id: RegionId): RegionId[] {
	return moku(id).adjacent.filter((n) => region(n).kind === "moku");
}

export function seaNeighbours(id: RegionId): RegionId[] {
	return region(id).adjacent.filter((n) => region(n).kind === "sea");
}

export function hasBeach(mokuId: RegionId, seaId: RegionId): boolean {
	return moku(mokuId).beaches.some((b) => b.sea === seaId);
}
