import { describe, expect, it } from "vitest";
import { codebaseScore } from "../src/codebase.ts";

describe("codebaseScore", () => {
	it("weights a large file more than a small one", () => {
		const score = codebaseScore([
			{ score: 10, lines: 100 },
			{ score: 5, lines: 300 },
		]);
		expect(score).toEqual({ files: 2, weighted: 6.25, mean: 7.5, atTen: 1 });
	});

	it("scores an empty set 10", () => {
		expect(codebaseScore([])).toEqual({ files: 0, weighted: 10, mean: 10, atTen: 0 });
	});
});
