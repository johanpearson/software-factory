import { describe, expect, it } from "vitest";
import type { PullClient, RunPull } from "./merge-pull.ts";
import { lease } from "./run-job-lease.ts";
import { runMerge } from "./run-merge.ts";

const APPROVED = "a".repeat(40);
const open: RunPull = {
	number: 7,
	url: "https://github.com/me/incubator/pull/7",
	state: "open",
	merged: false,
	headSha: APPROVED,
	mergeCommitSha: null,
};
const mergeStep = { type: "merge", approval: "acceptance", next: [{ to: "$succeed" }] };
const mergeLease = (merge?: { approvedCommit: string | null }) => ({
	...lease(),
	stepKey: "merge",
	step: { ...mergeStep, retry: { max: 1, backoffSeconds: 60 }, deadlineSeconds: 900 },
	merge,
});
const pulls = (found: RunPull | null, mergeError?: Error): PullClient => ({
	find: async () => found,
	squashMerge: async () => {
		if (mergeError) throw mergeError;
		return { mergeCommitSha: "c".repeat(40) };
	},
});

describe("runMerge", () => {
	it("completes with outcome merged and the pull request in the output", async () => {
		const result = await runMerge(mergeLease({ approvedCommit: APPROVED }), pulls(open));
		expect(result).toEqual({
			status: "completed",
			outcome: "merged",
			output: { pullRequestUrl: open.url, mergeCommitSha: "c".repeat(40) },
			artefacts: [],
		});
	});

	it("fails without a retry when the head differs from the approved commit", async () => {
		const result = await runMerge(
			mergeLease({ approvedCommit: APPROVED }),
			pulls({ ...open, headSha: "b".repeat(40) }),
		);
		expect(result).toMatchObject({ status: "failed", retryable: false });
	});

	it("fails without a retry when the engine found no approved commit", async () => {
		const result = await runMerge(mergeLease({ approvedCommit: null }), pulls(open));
		expect(result).toMatchObject({ status: "failed", retryable: false });
	});

	it("fails without a retry when the worker has no incubator", async () => {
		const result = await runMerge(mergeLease({ approvedCommit: APPROVED }), undefined);
		expect(result).toMatchObject({ status: "failed", retryable: false });
	});

	it("retries when GitHub or the network fails", async () => {
		const result = await runMerge(
			mergeLease({ approvedCommit: APPROVED }),
			pulls(open, new Error("GitHub answered 502")),
		);
		expect(result).toMatchObject({ status: "failed", retryable: true });
	});

	it("rejects a step that is not a merge step", async () => {
		const result = await runMerge(lease({}, { merge: { approvedCommit: APPROVED } }), pulls(open));
		expect(result).toMatchObject({ status: "failed", retryable: false });
	});
});
