import { describe, expect, it } from "vitest";
import {
	checkBaseline,
	type FileResult,
	rebaseline,
	THRESHOLDS,
	updateBaseline,
} from "../src/baseline.ts";

const finding = {
	rule: "complex-method",
	line: 7,
	message: "f: cognitive complexity 20",
	penalty: 0.75,
};

function result(path: string, score: number, test = false): FileResult {
	return { path, test, score, findings: score < 10 ? [finding] : [] };
}

const kinds = (results: FileResult[], baseline: Record<string, number>) =>
	checkBaseline(results, baseline).map((p) => [p.path, p.kind]);

describe("checkBaseline", () => {
	it("passes files at or above their threshold, and recorded files that kept their score", () => {
		expect(kinds([result("a.ts", THRESHOLDS.source), result("b.ts", 7)], { "b.ts": 7 })).toEqual(
			[],
		);
	});

	it("uses the lower threshold for test files", () => {
		expect(kinds([result("a.test.ts", THRESHOLDS.test, true)], {})).toEqual([]);
		expect(kinds([result("a.ts", THRESHOLDS.test)], {})).toEqual([["a.ts", "below-threshold"]]);
	});

	it("fails a recorded file that got worse, with its findings", () => {
		const [problem] = checkBaseline([result("b.ts", 6.9)], { "b.ts": 7 });
		expect(problem).toMatchObject({ kind: "worse", findings: [finding] });
		expect(problem?.message).toBe("scores 6.9, down from 7");
	});

	it("fails a recorded file that improved until the baseline is raised", () => {
		expect(kinds([result("b.ts", 7.5)], { "b.ts": 7 })).toEqual([["b.ts", "improved"]]);
	});

	it("fails a baseline entry for a file that no longer exists", () => {
		expect(kinds([], { "gone.ts": 7 })).toEqual([["gone.ts", "gone"]]);
	});
});

describe("updateBaseline", () => {
	it("raises improved scores, drops passing and missing files, and never lowers or adds", () => {
		const results = [
			result("better.ts", 8),
			result("worse.ts", 6),
			result("fixed.ts", 9.8),
			result("new.ts", 5),
		];
		const baseline = { "better.ts": 7, "worse.ts": 7, "fixed.ts": 7, "gone.ts": 7 };
		expect(updateBaseline(results, baseline)).toEqual({ "better.ts": 8, "worse.ts": 7 });
	});
});

describe("rebaseline", () => {
	it("records every file below its threshold, sorted by path", () => {
		const baseline = rebaseline([
			result("z.ts", 9),
			result("a.ts", 9.6),
			result("m.test.ts", 7, true),
		]);
		expect(Object.entries(baseline)).toEqual([
			["m.test.ts", 7],
			["z.ts", 9],
		]);
	});
});
