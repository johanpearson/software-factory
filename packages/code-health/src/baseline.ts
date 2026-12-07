// The ratchet. quality/code-health.json records the score of every file still below its
// threshold. A recorded file may not get worse, and when it gets better the record must be
// raised in the same change, so the improvement cannot be given back later.
import type { Finding } from "./score.ts";

export type Baseline = Record<string, number>;

export const THRESHOLDS = { source: 9.5, test: 8 } as const;

export interface FileResult {
	path: string;
	test: boolean;
	score: number;
	findings: Finding[];
}

export type ProblemKind = "below-threshold" | "worse" | "improved" | "gone";

export interface Problem {
	path: string;
	kind: ProblemKind;
	message: string;
	findings: Finding[];
}

export function thresholdFor(result: Pick<FileResult, "test">): number {
	return result.test ? THRESHOLDS.test : THRESHOLDS.source;
}

export function checkBaseline(results: FileResult[], baseline: Baseline): Problem[] {
	const problems: Problem[] = [];
	const byPath = new Map(results.map((r) => [r.path, r]));
	for (const result of results) {
		const recorded = baseline[result.path];
		const threshold = thresholdFor(result);
		const problem = (kind: ProblemKind, message: string) =>
			problems.push({ path: result.path, kind, message, findings: result.findings });
		if (recorded === undefined) {
			if (result.score < threshold) {
				problem("below-threshold", `scores ${result.score}, below the ${threshold} threshold`);
			}
		} else if (result.score < recorded) {
			problem("worse", `scores ${result.score}, down from ${recorded}`);
		} else if (result.score > recorded) {
			problem(
				"improved",
				`scores ${result.score}, up from ${recorded}: run \`pnpm health --update\``,
			);
		}
	}
	for (const path of Object.keys(baseline)) {
		if (!byPath.has(path)) {
			problems.push({
				path,
				kind: "gone",
				message: "is in the baseline but no longer exists: run `pnpm health --update`",
				findings: [],
			});
		}
	}
	return problems.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Raises recorded scores that improved and drops files that reached their threshold or no
 * longer exist. Never lowers a score and never adds a file: a file that got worse stays failing.
 */
export function updateBaseline(results: FileResult[], baseline: Baseline): Baseline {
	const byPath = new Map(results.map((r) => [r.path, r]));
	const next: Baseline = {};
	for (const [path, recorded] of Object.entries(baseline)) {
		const result = byPath.get(path);
		if (!result || result.score >= thresholdFor(result)) continue;
		next[path] = Math.max(recorded, result.score);
	}
	return sortBaseline(next);
}

/**
 * Records today's score for every file below its threshold. Only for creating the baseline
 * and for a change to the rules themselves, where the diff of the file is reviewed in the PR.
 */
export function rebaseline(results: FileResult[]): Baseline {
	const next: Baseline = {};
	for (const result of results) {
		if (result.score < thresholdFor(result)) next[result.path] = result.score;
	}
	return sortBaseline(next);
}

function sortBaseline(baseline: Baseline): Baseline {
	return Object.fromEntries(
		Object.entries(baseline).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
	);
}
