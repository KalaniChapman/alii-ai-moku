import { describe, expect, it } from "vitest";
import { REGIONS } from "../src/engine/board";
import { regionBox } from "../src/ui/battleView";

describe("region bounding boxes", () => {
	it("contain each region's label point and stay on the board", () => {
		for (const r of REGIONS) {
			const b = regionBox(r.id);
			expect(b.w, r.id).toBeGreaterThan(5);
			expect(b.w, r.id).toBeLessThan(600);
			expect(r.label[0], r.id).toBeGreaterThanOrEqual(b.x - 1);
			expect(r.label[0], r.id).toBeLessThanOrEqual(b.x + b.w + 1);
			expect(r.label[1], r.id).toBeGreaterThanOrEqual(b.y - 1);
			expect(r.label[1], r.id).toBeLessThanOrEqual(b.y + b.h + 1);
		}
	});
});
