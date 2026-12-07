import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { posix } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);
const RunId = z.uuid();

export const runBranch = (runId: string) => `factory/run-${RunId.parse(runId)}`;

const RUN_BRANCH = /^factory\/run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns the branch if it has the shape `runBranch` makes; anything else is refused. */
export function runBranchOnly(branch: string): string {
	if (!RUN_BRANCH.test(branch)) throw new Error(`"${branch}" is not a run branch`);
	return branch;
}

export interface WorktreeInput {
	/** The product repository's main checkout. */
	repoDir: string;
	/** Where worktrees live, on the Linux filesystem (ADR 0008). */
	workspacesRoot: string;
	runId: string;
}

/**
 * Gives a job its own worktree on `factory/run-<id>`. Later steps and retries of the same run
 * reuse the branch and its work in progress. Git runs without a shell, and the run id is a
 * validated UUID, so it cannot inject into the path or the command line.
 */
export async function ensureWorktree(
	input: WorktreeInput,
): Promise<{ path: string; branch: string }> {
	const branch = runBranch(input.runId);
	const path = posix.join(input.workspacesRoot, input.runId);
	if (existsSync(path)) return { path, branch };

	const git = (...args: string[]) => run("git", ["-C", input.repoDir, ...args]);
	const branchExists = await git("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).then(
		() => true,
		() => false,
	);
	if (branchExists) await git("worktree", "add", path, branch);
	else await git("worktree", "add", "-b", branch, path);
	return { path, branch };
}
