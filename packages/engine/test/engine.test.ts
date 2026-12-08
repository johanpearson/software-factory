import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DefinitionConflictError, InvalidEventError, type WorkflowEngine } from "../src/index.ts";
import { agentJob } from "./agent-job.ts";
import { draftReviewDefinition, uniqueKey } from "./draft-review.ts";
import { eventTypes } from "./event-types.ts";
import { operator, startEngine, worker } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { runRow } from "./run-row.ts";
import { currentStep, decideCurrent, steps } from "./step-queries.ts";

let engine: WorkflowEngine;
let db: pg.Client;

beforeAll(async () => {
	engine = await startEngine();
	db = await ownerClient();
});

afterAll(async () => {
	await engine?.stop();
	await db?.end();
});

async function newRun(key = uniqueKey("flow")) {
	await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
	const { runId } = await engine.runs.start(
		{ definitionKey: key, context: { product: "demo" } },
		operator,
	);
	return runId;
}

/** A run whose draft step is done, so it waits at the review approval. */
async function runAtApproval() {
	const runId = await newRun();
	await engine.runs.completeStep((await currentStep(db, runId)).id, { outcome: "done" }, worker);
	return runId;
}

describe("a run through agent_task and approval", () => {
	it("queues the first step, gates on approval, and succeeds when approved", async () => {
		const runId = await newRun();
		const draft = await currentStep(db, runId);
		expect(draft).toMatchObject({ step_key: "draft", status: "queued", attempt: 1 });
		expect(await agentJob(db, draft.id)).toMatchObject({ state: "created" });

		const output = { path: "brief.md" };
		const completed = await engine.runs.completeStep(draft.id, { outcome: "done", output }, worker);
		expect(completed).toEqual({ applied: true });
		const review = await currentStep(db, runId);
		expect(review).toMatchObject({ step_key: "review", status: "waiting_approval" });
		expect(await runRow(db, runId)).toMatchObject({
			status: "waiting_approval",
			current_step_key: "review",
		});
		const { rows: approvals } = await db.query(
			"select kind, status, risk, step_run_id from approval where run_id = $1",
			[runId],
		);
		expect(approvals).toEqual([
			{ kind: "stage_gate", status: "pending", risk: "medium", step_run_id: review.id },
		]);

		await decideCurrent(engine, db, runId, "approved");
		expect(await runRow(db, runId)).toMatchObject({ status: "succeeded" });
		expect(await eventTypes(db, runId)).toEqual([
			"run.created",
			"step.entered",
			"step.succeeded",
			"step.entered",
			"approval.requested",
			"approval.decided",
			"step.succeeded",
			"run.succeeded",
		]);
		const { rows: audits } = await db.query<{ action: string }>(
			"select action from audit_event where subject_id = $1 or data->>'runId' = $1 order by id",
			[runId],
		);
		expect(audits.map((a) => a.action)).toEqual([
			"workflow_run.started",
			"step_run.step_completed",
			"approval.decided",
			"step_run.step_completed",
		]);
	});

	it("loops back to rework when changes are requested", async () => {
		const runId = await runAtApproval();
		await decideCurrent(engine, db, runId, "changes_requested");
		expect(await currentStep(db, runId)).toMatchObject({
			step_key: "draft",
			attempt: 2,
			status: "queued",
		});
		expect(await runRow(db, runId)).toMatchObject({ status: "running", current_step_key: "draft" });
	});

	it("ends the run as rejected, not failed, when the approval is rejected", async () => {
		const runId = await runAtApproval();
		await decideCurrent(engine, db, runId, "rejected");
		expect(await runRow(db, runId)).toMatchObject({ status: "rejected" });
		expect(await eventTypes(db, runId)).toContain("run.rejected");
	});

	it("refuses an outcome the step does not declare and changes nothing", async () => {
		const runId = await newRun();
		const draft = await currentStep(db, runId);
		await expect(
			engine.runs.completeStep(draft.id, { outcome: "approved" }, worker),
		).rejects.toThrow(InvalidEventError);
		expect(await currentStep(db, runId)).toMatchObject({ id: draft.id, status: "queued" });
	});
});

describe("definition versions", () => {
	it("re-registers identical content as a no-op and refuses changed content", async () => {
		const key = uniqueKey("versions");
		const first = await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
		expect(first.created).toBe(true);
		expect(await engine.runs.registerDefinition(draftReviewDefinition(key), operator)).toEqual({
			id: first.id,
			created: false,
		});
		const changed = draftReviewDefinition(key);
		changed.steps.draft.instructions = "Something else.";
		await expect(engine.runs.registerDefinition(changed, operator)).rejects.toThrow(
			DefinitionConflictError,
		);
	});

	it("pins a run to the version it started on", async () => {
		const key = uniqueKey("pinned");
		await engine.runs.registerDefinition(draftReviewDefinition(key, 1), operator);
		const { runId } = await engine.runs.start({ definitionKey: key }, operator);

		// v2 skips the review gate.
		const { draft } = draftReviewDefinition(key, 2).steps;
		const v2 = {
			key,
			version: 2,
			start: "draft",
			steps: { draft: { ...draft, next: [{ to: "$succeed" }] } },
		};
		await engine.runs.registerDefinition(v2, operator);

		await engine.runs.completeStep((await currentStep(db, runId)).id, { outcome: "done" }, worker);
		expect(await currentStep(db, runId)).toMatchObject({ step_key: "review" });

		const { runId: newer } = await engine.runs.start({ definitionKey: key }, operator);
		await engine.runs.completeStep((await currentStep(db, newer)).id, { outcome: "done" }, worker);
		expect(await runRow(db, newer)).toMatchObject({ status: "succeeded" });
	});
});

describe("cooperative cancel", () => {
	it("cancels a queued step at once and withdraws its job", async () => {
		const runId = await newRun();
		const draft = await currentStep(db, runId);
		expect(await engine.runs.cancel(runId, "not needed", operator)).toEqual({ applied: true });
		expect(await runRow(db, runId)).toMatchObject({ status: "cancelled" });
		expect(await currentStep(db, runId)).toMatchObject({ status: "cancelled" });
		expect(await agentJob(db, draft.id)).toMatchObject({ state: "cancelled" });
		expect(await engine.runs.cancel(runId, "again", operator)).toMatchObject({ applied: false });
	});

	it("cancels a pending approval", async () => {
		const runId = await runAtApproval();
		await engine.runs.cancel(runId, "not needed", operator);
		const { rows } = await db.query("select status from approval where run_id = $1", [runId]);
		expect(rows).toEqual([{ status: "cancelled" }]);
		expect(await runRow(db, runId)).toMatchObject({ status: "cancelled" });
	});

	it("waits for the worker to stop a running step", async () => {
		const runId = await newRun();
		const draft = await currentStep(db, runId);
		// Leasing (issue #10) will move a step to running; simulate it.
		await db.query("update step_run set status = 'running' where id = $1", [draft.id]);

		await engine.runs.cancel(runId, "operator", operator);
		expect(await runRow(db, runId)).toMatchObject({ status: "cancelling" });
		expect(await currentStep(db, runId)).toMatchObject({ status: "running" });

		expect(await engine.runs.acknowledgeCancel(draft.id, worker)).toEqual({ applied: true });
		expect(await runRow(db, runId)).toMatchObject({ status: "cancelled" });
		expect(await steps(db, runId)).toMatchObject([{ status: "cancelled" }]);
	});
});
