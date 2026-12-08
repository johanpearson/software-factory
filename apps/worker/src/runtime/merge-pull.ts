// Merges a run's pull request, but only at the commit the operator approved. The decision is a
// plain function over a small client so it is tested without GitHub; the client is the only part
// that knows the REST shapes.
import { runBranchOnly } from "./run-branch-only.ts";

export interface RunPull {
	number: number;
	url: string;
	state: "open" | "closed";
	merged: boolean;
	/** The tip of the run branch now. */
	headSha: string;
	/** Set once merged. */
	mergeCommitSha: string | null;
}

export interface PullClient {
	/** The newest pull request whose head is `branch`, open or not. */
	find(branch: string): Promise<RunPull | null>;
	/** Squash-merges; GitHub refuses if the head is no longer `expectedHead`. */
	squashMerge(pull: RunPull, expectedHead: string): Promise<{ mergeCommitSha: string }>;
}

export type MergeVerdict =
	| { merged: true; pullRequestUrl: string; mergeCommitSha: string | null }
	| { merged: false; error: string; retryable: boolean };

export interface MergeRequest {
	branch: string;
	/** The commit the approval is bound to. */
	approvedCommit: string;
}

const short = (sha: string) => sha.slice(0, 12);

/** What to do with the pull request in its current state. Already merged counts as success. */
export async function mergeRunPull(
	client: PullClient,
	{ branch, approvedCommit }: MergeRequest,
): Promise<MergeVerdict> {
	const pull = await client.find(runBranchOnly(branch));
	if (!pull)
		return { merged: false, error: `no pull request found for ${branch}`, retryable: false };
	if (pull.merged) {
		return { merged: true, pullRequestUrl: pull.url, mergeCommitSha: pull.mergeCommitSha };
	}
	if (pull.state === "closed") {
		return {
			merged: false,
			error: `pull request ${pull.url} was closed without merging`,
			retryable: false,
		};
	}
	if (pull.headSha !== approvedCommit) {
		return {
			merged: false,
			error: `the pull request ends at ${short(pull.headSha)} but the approval covers ${short(approvedCommit)}; nothing was merged`,
			retryable: false,
		};
	}
	const done = await client.squashMerge(pull, approvedCommit);
	return { merged: true, pullRequestUrl: pull.url, mergeCommitSha: done.mergeCommitSha };
}
