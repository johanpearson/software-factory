// The merge step (#123): a worker job that merges what an approval covered. The engine tells the
// worker which commit that was; the worker decides whether the pull request still ends there.
import { describe, expect, it } from "vitest";
import { definition, ref, setFile, sha, useBindingWorld } from "./binding-fixture.ts";
import { uniqueKey } from "./draft-review.ts";
import { operator } from "./helpers.ts";
import { runRow } from "./run-row.ts";

const w = useBindingWorld();
interface Doc {
	name: string;
	c: string;
}
const doc = ({ name, c }: Doc) => ({ path: `ideas/${name}/assessment.md`, c });

/** draft -> review (bound to draft) -> merge -> succeed; changes_requested loops back to draft. */
async function startMergeRun(): Promise<string> {
	const key = uniqueKey("merge");
	const base = definition({ key, bind: "draft" });
	await w.engine.runs.registerDefinition(
		{
			...base,
			steps: {
				...base.steps,
				review: {
					...base.steps.review,
					next: [
						{ when: { outcome: "approved" }, to: "merge" },
						{ when: { outcome: "changes_requested" }, to: "draft" },
						{ when: { outcome: "rejected" }, to: "$reject" },
					],
				},
				merge: {
					type: "merge",
					approval: "review",
					retry: { max: 1, backoffSeconds: 1 },
					next: [{ to: "$succeed" }],
				},
			},
		},
		operator,
	);
	return (await w.engine.runs.start({ definitionKey: key }, operator)).runId;
}

async function approveDraft(run: { runId: string; doc: Doc }) {
	const { runId } = run;
	setFile(doc(run.doc));
	await w.finish(await w.leaseFor(runId), [ref(doc(run.doc))]);
	await w.decide({ approvalId: (await w.approvalOf(runId)).id, decision: "approved" });
}

describe("merge step", () => {
	it("leases with the commit the approval is bound to, and ends the run when merged", async () => {
		const runId = await startMergeRun();
		await approveDraft({ runId, doc: { name: "m1", c: "a" } });

		const job = await w.leaseFor(runId);
		expect(job.stepKey).toBe("merge");
		expect(job.merge).toEqual({ approvedCommit: sha("a") });

		await w.engine.workers.finishJob(
			{ stepRunId: job.stepRunId, workerId: w.workerId },
			{ status: "completed", outcome: "merged", artefacts: [] },
		);
		expect(await runRow(w.db, runId)).toMatchObject({ status: "succeeded" });
	});

	it("names the commit of the latest approval after a round of changes", async () => {
		const runId = await startMergeRun();
		setFile(doc({ name: "m2", c: "a" }));
		await w.finish(await w.leaseFor(runId), [ref(doc({ name: "m2", c: "a" }))]);
		await w.decide({
			approvalId: (await w.approvalOf(runId)).id,
			decision: "changes_requested",
			reason: "again",
		});
		await approveDraft({ runId, doc: { name: "m2", c: "b" } });

		expect((await w.leaseFor(runId)).merge).toEqual({ approvedCommit: sha("b") });
	});

	it("retries a failed merge, then fails the run when attempts run out", async () => {
		const runId = await startMergeRun();
		await approveDraft({ runId, doc: { name: "m3", c: "a" } });
		const fail = (stepRunId: string) =>
			w.engine.workers.finishJob(
				{ stepRunId, workerId: w.workerId },
				{ status: "failed", error: "GitHub is away", retryable: true },
			);

		await fail((await w.leaseFor(runId)).stepRunId);
		const retry = await w.leaseFor(runId);
		expect(retry.stepKey).toBe("merge");
		expect(retry.attempt).toBe(2);
		await fail(retry.stepRunId);

		expect(await runRow(w.db, runId)).toMatchObject({ status: "failed" });
	});

	it("leaves the merge field off an ordinary job", async () => {
		const job = await w.leaseFor(await startMergeRun());
		expect(job.stepKey).toBe("draft");
		expect(job.merge).toBeUndefined();
	});
});
