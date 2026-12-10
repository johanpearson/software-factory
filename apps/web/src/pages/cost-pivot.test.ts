import type { PeriodCost } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { pivot } from "./cost-pivot.ts";

const row = (period: string, key: string | null, notionalCostUsd: number): PeriodCost => ({
	period,
	key,
	name: null,
	sessions: 1,
	inputTokens: 0,
	outputTokens: 0,
	notionalCostUsd,
});

describe("pivot", () => {
	it("puts each key on one row, in period order, the most expensive first", () => {
		const periods = ["2026-11-30", "2026-12-07"];
		const rows = [
			row("2026-12-07", "a", 1),
			row("2026-11-30", null, 3),
			row("2026-11-30", "a", 0.5),
		];
		expect(pivot(rows, periods)).toEqual([
			{ key: null, name: null, costs: [3, 0], total: 3 },
			{ key: "a", name: null, costs: [0.5, 1], total: 1.5 },
		]);
	});

	it("leaves out periods the page does not show", () => {
		expect(pivot([row("2026-01-05", "a", 1)], ["2026-12-07"])).toEqual([]);
	});
});
