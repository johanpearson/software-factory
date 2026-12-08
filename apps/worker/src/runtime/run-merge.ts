import { type JobLease, type JobResult, MergeStep } from "@factory/contracts";
import { mergeRunPull, type PullClient } from "./merge-pull.ts";
import { failed } from "./session-result.ts";
import { runBranch } from "./worktree.ts";

/** Runs a `merge` step: squash-merges the run's pull request at the approved commit. */
export async function runMerge(lease: JobLease, pulls: PullClient | undefined): Promise<JobResult> {
	if (!MergeStep.safeParse(lease.step).success) {
		return failed("the leased step is not a valid merge step", false);
	}
	const approvedCommit = lease.merge?.approvedCommit;
	if (!approvedCommit) {
		return failed(
			"the approval this step merges is not approved or is bound to no single commit",
			false,
		);
	}
	if (!pulls) {
		return failed(
			"the step merges a pull request but this worker has no incubator configured",
			false,
		);
	}
	try {
		const verdict = await mergeRunPull(pulls, { branch: runBranch(lease.runId), approvedCommit });
		if (!verdict.merged) return failed(verdict.error, verdict.retryable);
		return {
			status: "completed",
			outcome: "merged",
			output: { pullRequestUrl: verdict.pullRequestUrl, mergeCommitSha: verdict.mergeCommitSha },
			artefacts: [],
		};
	} catch (err) {
		// GitHub or the network; a retry looks at the pull request again.
		return failed(`could not merge: ${err instanceof Error ? err.message : String(err)}`, true);
	}
}
