// Artefacts a worker reports at completion, and the approval step that binds them (issue #43).
import { describe, expect, it } from "vitest";
import {
	definition,
	hash,
	type Letter,
	ref,
	setFile,
	sha,
	useBindingWorld,
} from "./binding-fixture.ts";
import { uniqueKey } from "./draft-review.ts";
import { eventTypes } from "./event-types.ts";
import { operator } from "./helpers.ts";
import { runRow } from "./run-row.ts";

const w = useBindingWorld();
type DocName = string;

/** A bound run waiting at its approval, on a document the resolver still serves unchanged. */
async function waitingAt(name: DocName) {
	const { runId, job } = await w.startRun("draft");
	setFile(doc(name, "a"));
	await w.finish(job, [ref(doc(name, "a"))]);
	return { runId, approvalId: (await w.approvalOf(runId)).id };
}
const doc = (name: DocName, c: Letter) => ({ path: `ideas/${name}/assessment.md`, c });

describe("artefacts reported at completion", () => {
	it("records them with the run and the step run", async () => {
		const { runId, job } = await w.startRun();
		await w.finish(job, [ref(doc("a", "a"))]);

		const { rows } = await w.db.query(
			"select run_id, step_run_id, type, repo, path, commit_sha, content_hash from artefact where run_id = $1",
			[runId],
		);
		expect(rows).toEqual([
			{
				run_id: runId,
				step_run_id: job.stepRunId,
				type: "assessment",
				repo: "me/incubator",
				path: "ideas/a/assessment.md",
				commit_sha: sha("a"),
				content_hash: hash("a"),
			},
		]);
		expect(await eventTypes(w.db, runId)).toContain("artefacts.recorded");
		expect((await w.engine.runs.get(runId)).artefacts).toMatchObject([
			{ path: "ideas/a/assessment.md", commitSha: sha("a") },
		]);
	});

	it("fails the step, without a retry, when a declared type is missing", async () => {
		const { runId, job } = await w.startRun();
		await w.finish(job, []);
		expect(await runRow(w.db, runId)).toMatchObject({ status: "failed" });
		const { rows } = await w.db.query("select error from step_run where id = $1", [job.stepRunId]);
		expect(rows[0].error).toMatch(/no artefact reported for assessment/);
	});

	it("fails the step when the worker reports a type the step did not declare", async () => {
		const { runId, job } = await w.startRun();
		await w.finish(job, [ref(doc("a", "a")), { ...ref({ path: "x.md", c: "b" }), type: "other" }]);
		expect(await runRow(w.db, runId)).toMatchObject({ status: "failed" });
		const { rows } = await w.db.query("select count(*)::int as n from artefact where run_id = $1", [
			runId,
		]);
		expect(rows[0].n).toBe(0);
	});

	it("fails the step, without a retry or a row, when the repository is not configured (#207)", async () => {
		const { runId, job } = await w.startRun();
		const outside = { ...ref(doc("outside", "o")), repo: "evil/repo" };
		await expect(w.finish(job, [outside])).resolves.toEqual({ applied: true });

		expect(await runRow(w.db, runId)).toMatchObject({ status: "failed" });
		const { rows } = await w.db.query("select error from step_run where run_id = $1", [runId]);
		expect(rows).toEqual([
			{ error: "artefacts reported in evil/repo, which is not configured for artefacts" },
		]);
		const recorded = await w.db.query(
			"select count(*)::int as n from artefact where repo = 'evil/repo'",
		);
		expect(recorded.rows[0].n).toBe(0);
	});

	it("refuses an approval request bound to a repository that is not configured (#207)", async () => {
		const request = {
			kind: "stage_gate" as const,
			risk: "low" as const,
			requestedAction: "Approve",
			reason: "outside",
			riskNotes: [],
			artefacts: [{ ...ref(doc("outside-approval", "p")), repo: "evil/repo" }],
		};
		await expect(w.engine.approvals.create(request, operator)).rejects.toThrow(
			/evil\/repo, which is not configured for artefacts/,
		);
		const { rows } = await w.db.query("select count(*)::int as n from approval where reason = $1", [
			"outside",
		]);
		expect(rows[0].n).toBe(0);
	});

	it("refuses the same commit with a different content hash", async () => {
		const first = await w.startRun();
		await w.finish(first.job, [ref(doc("dup", "d"))]);
		const second = await w.startRun();
		await expect(
			w.finish(second.job, [{ ...ref(doc("dup", "d")), contentHash: hash("z") }]),
		).rejects.toThrow(/different content hash/);
	});
});

describe("an approval step with bind", () => {
	it("binds the exact commit and hash the step reported", async () => {
		const { runId, job } = await w.startRun("draft");
		await w.finish(job, [ref(doc("a", "a"))]);

		const { view } = await w.approvalOf(runId);
		expect(view).toMatchObject({
			status: "pending",
			artefacts: [
				{
					type: "assessment",
					repo: "me/incubator",
					path: "ideas/a/assessment.md",
					commitSha: sha("a"),
					contentHash: hash("a"),
				},
			],
		});
	});

	it("approves when the content is unchanged", async () => {
		const { runId, approvalId } = await waitingAt("ok");

		const decided = await w.decide({ approvalId, decision: "approved" });
		expect(decided.result).toBe("decided");
		expect(await runRow(w.db, runId)).toMatchObject({ status: "succeeded" });
	});

	it("invalidates the approval when the content changes after the request", async () => {
		const { runId, approvalId } = await waitingAt("chg");
		setFile(doc("chg", "c"));

		const result = await w.decide({ approvalId, decision: "approved" });
		if (result.result !== "invalidated") throw new Error(`expected invalidated: ${result.result}`);
		expect(result.replacement).toMatchObject({
			status: "pending",
			artefacts: [{ commitSha: sha("c"), contentHash: hash("c") }],
		});
		expect(await runRow(w.db, runId)).toMatchObject({ status: "waiting_approval" });
	});

	it.each([
		["binds the latest visit, not the one the operator sent back", "loop", "b"],
		["binds a repeated commit on the second visit (the agent changed nothing)", "same", "a"],
	])("%s", async (_what, name, second) => {
		const { runId, approvalId } = await waitingAt(name);
		await w.decide({ approvalId, decision: "changes_requested", reason: "tighten it" });
		await w.finish(await w.leaseFor(runId), [ref(doc(name, second))]);

		const again = await w.approvalOf(runId);
		expect(again.id).not.toBe(approvalId);
		expect(again.view.artefacts).toMatchObject([{ commitSha: sha(second) }]);
	});

	it("hands the operator's reason and the previous document to the next attempt (#109)", async () => {
		const { runId, job } = await w.startRun("draft");
		expect(job.runContext).not.toHaveProperty("revision");
		await w.finish(job, [ref(doc("rev", "a"))]);
		const first = await w.approvalOf(runId);
		setFile(doc("rev", "a"));
		await w.decide({
			approvalId: first.id,
			decision: "changes_requested",
			reason: "x".repeat(5000),
		});

		const again = await w.leaseFor(runId);
		const revision = again.runContext.revision as { reason: string; previousArtefacts: unknown[] };
		expect(revision.previousArtefacts).toEqual([
			{ type: "assessment", repo: "me/incubator", path: "ideas/rev/assessment.md" },
		]);
		// Bounded, and marked as cut so the agent knows it is not the whole reason.
		expect(revision.reason.length).toBeLessThan(2100);
		expect(revision.reason.endsWith("…")).toBe(true);
	});

	it("does not carry the reason on to a step after the approval (#109)", async () => {
		const key = uniqueKey("revnext");
		const base = definition({ key, bind: "draft" });
		await w.engine.runs.registerDefinition(
			{
				...base,
				steps: {
					...base.steps,
					review: {
						...base.steps.review,
						next: [
							{ when: { outcome: "approved" }, to: "publish" },
							{ when: { outcome: "changes_requested" }, to: "draft" },
							{ when: { outcome: "rejected" }, to: "$reject" },
						],
					},
					publish: {
						type: "agent_task",
						role: "product_manager",
						instructions: "Publish it.",
						next: [{ to: "$succeed" }],
					},
				},
			},
			operator,
		);
		const { runId } = await w.engine.runs.start({ definitionKey: key }, operator);
		setFile(doc("next", "a"));

		await w.finish(await w.leaseFor(runId), [ref(doc("next", "a"))]);
		await w.decide({
			approvalId: (await w.approvalOf(runId)).id,
			decision: "changes_requested",
			reason: "tighten it",
		});
		const again = await w.leaseFor(runId);
		expect(again.runContext).toHaveProperty("revision");
		await w.finish(again, [ref(doc("next", "a"))]);
		await w.decide({ approvalId: (await w.approvalOf(runId)).id, decision: "approved" });

		const publish = await w.leaseFor(runId);
		expect(publish.stepKey).toBe("publish");
		expect(publish.runContext).not.toHaveProperty("revision");
	});

	it("leaves an approval without bind unbound, as before", async () => {
		const { runId, job } = await w.startRun();
		await w.finish(job, [ref(doc("nb", "a"))]);
		expect((await w.approvalOf(runId)).view.artefacts).toEqual([]);
	});
});

describe("definitions", () => {
	it("reject a bind that does not name an agent_task with produces", async () => {
		const key = uniqueKey("badbind");
		for (const bind of ["review", "nowhere"]) {
			await expect(
				w.engine.runs.registerDefinition(definition({ key, bind }), operator),
			).rejects.toThrow(/must be an agent_task step that declares produces/);
		}
	});
});
