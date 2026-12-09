import { describe, expect, it } from "vitest";
import { type Change, checkChanges } from "../src/ratchet.ts";
import type { RepoPath } from "../src/types.ts";

const finding = {
	rule: "cognitive-complexity",
	line: 7,
	message: "f: cognitive complexity 20",
	penalty: 0.75,
};
const THRESHOLD = 10;
const scored = (score: number) => ({ score, findings: score < THRESHOLD ? [finding] : [] });

interface Case {
	path: string;
	now: number;
	/** Absent for a new file. */
	base?: number;
}

function change({ path, now, base }: Case): Change {
	return {
		path: path as RepoPath,
		now: scored(now),
		...(base === undefined ? {} : { base: scored(base) }),
	};
}

const failing = (changes: Change[], threshold = THRESHOLD) =>
	checkChanges(changes, threshold).map((p) => [p.path, p.message]);

describe("checkChanges", () => {
	it("passes a new file at 10 and a changed file that kept or raised its score", () => {
		expect(
			failing([
				change({ path: "new.ts", now: 10 }),
				change({ path: "same.ts", now: 7, base: 7 }),
				change({ path: "better.ts", now: 8, base: 7 }),
			]),
		).toEqual([]);
	});

	it("fails a new file below 10, for tests too, with its findings", () => {
		const [problem] = checkChanges([change({ path: "new.test.ts", now: 9.99 })], THRESHOLD);
		expect(problem).toEqual({
			path: "new.test.ts",
			message: "is new and scores 9.99; new files must score 10",
			findings: [finding],
		});
	});

	it("fails a changed file whose score went down, even one still above most files", () => {
		expect(
			failing([
				change({ path: "b.ts", now: 9.8, base: 10 }),
				change({ path: "a.ts", now: 6.9, base: 7 }),
			]),
		).toEqual([
			["a.ts", "scores 6.9, down from 7 on main"],
			["b.ts", "scores 9.8, down from 10 on main"],
		]);
	});

	it("holds a new file to a lower threshold when the config sets one", () => {
		const changes = [change({ path: "new.ts", now: 8.5 }), change({ path: "low.ts", now: 7.9 })];
		expect(failing(changes, 8)).toEqual([
			["low.ts", "is new and scores 7.9; new files must score 8"],
		]);
	});
});
