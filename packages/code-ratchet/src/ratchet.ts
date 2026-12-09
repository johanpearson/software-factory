// The ratchet. A change may not make any file's score lower than it was where the branch left
// main, and a new file must score 10. Nothing is recorded: the base commit is the record, so
// there is no baseline file to update or forget (ADR 0011).
import type { Finding } from "./score.ts";
import type { RepoPath } from "./types.ts";

export interface Scored {
	score: number;
	findings: Finding[];
}

export interface Change {
	path: RepoPath;
	now: Scored;
	/** The file's score at the base commit, under its old path if it was renamed. Absent for a new file. */
	base?: Scored;
}

export interface Problem {
	path: RepoPath;
	message: string;
	findings: Finding[];
}

/** `threshold` is the score a new file must reach (config.ts). */
export function checkChanges(changes: Change[], threshold: number): Problem[] {
	return changes
		.flatMap((change) => {
			const message = problemWith(change, threshold);
			return message ? [{ path: change.path, message, findings: change.now.findings }] : [];
		})
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function problemWith({ now, base }: Change, threshold: number): string | undefined {
	if (!base) {
		return now.score < threshold
			? `is new and scores ${now.score}; new files must score ${threshold}`
			: undefined;
	}
	return now.score < base.score
		? `scores ${now.score}, down from ${base.score} on main`
		: undefined;
}
