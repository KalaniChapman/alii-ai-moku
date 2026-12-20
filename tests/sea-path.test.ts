// Lines for waʻa go round the islands, not across them
import { expect, it } from "vitest";
import { SEAS, region } from "../src/engine/board";
import { overLand, seaPath, smooth } from "../src/ui/seaPath";

const along = (pts: [number, number][]): [number, number][] =>
	pts.slice(1).flatMap((b, i) => Array.from({ length: 40 }, (_, k): [number, number] => [pts[i][0] + ((b[0] - pts[i][0]) * k) / 40, pts[i][1] + ((b[1] - pts[i][1]) * k) / 40]));

it("finds a way over water between every pair of neighbouring sea zones", () => {
	const bad: string[] = [];
	const t0 = performance.now();
	for (const a of SEAS) for (const id of a.adjacent) {
		const b = region(id);
		if (b.kind !== "sea") continue;
		const from: [number, number] = [a.label[0], a.label[1] + 10];
		const path = seaPath(from, b.label, [a.id, b.id]);
		expect(path[0]).toEqual(from);
		expect(path[path.length - 1]).toEqual(b.label);
		const land = along(path).filter(overLand).length;
		if (land) bad.push(`${a.name} to ${b.name}: ${land}`);
		expect(smooth(path).startsWith("M ")).toBe(true);
	}
	console.log(`${(performance.now() - t0).toFixed(0)} ms`);
	expect(bad).toEqual([]);
});
