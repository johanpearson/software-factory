// The recovery cases the DBOS spike made a precondition for owning the engine
// (docs/spikes/2026-12-02-dbos-vs-own-engine.md): crash and restart, duplicate delivery,
// retry exhaustion, plus atomicity of a transition with its job enqueue.
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkflowEngine } from "../src/index.ts";
import { agentJob } from "./agent-job.ts";
import { draftReviewDefinition, uniqueKey } from "./draft-review.ts";
import { eventTypes } from "./event-types.ts";
import { operator, startEngine, worker } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { runRow } from "./run-row.ts";
import { currentStep, decideCurrent, steps } from "./step-queries.ts";
import { waitFor } from "./wait-for.ts";

let db: pg.Client;

beforeAll(async () => {
	db = await ownerClient();
});

afterAll(async () => {
	await db?.end();
});

async function withEngine<T>(fn: (engine: WorkflowEngine) => Promise<T>): Promise<T> {
	const engine = await startEngine();
	try {
		return await fn(engine);
	} finally {
		await engine.stop();
	}
}

/** Two agent tasks in a row, with a short deadline so timer tests stay fast. */
function twoTasks(key: string, deadlineSeconds = 3600) {
	const task = (to: string) => ({
		type: "agent_task" as const,
		role: "developer",
		instructions: "Work.",
		retry: { max: 1, backoffSeconds: 1 },
		deadlineSeconds,
		next: [{ to }],
	});
	return {
		key,
		version: 1,
		start: "first",
		steps: { first: task("second"), second: task("$succeed") },
	};
}

async function start(engine: WorkflowEngine, definition: { key: string }) {
	await engine.runs.registerDefinition(definition, operator);
	return (await engine.runs.start({ definitionKey: definition.key }, operator)).runId;
}

describe("crash and restart", () => {
	it("continues a run on a new engine process after the first one stops", async () => {
		const def = draftReviewDefinition(uniqueKey("restart"));
		const runId = await withEngine((engine) => start(engine, def));

		// No engine runs here. A fresh one picks up where the stored state says the run is.
		await withEngine(async (engine) => {
			await engine.runs.completeStep(
				(await currentStep(db, runId)).id,
				{ outcome: "done" },
				worker,
			);
			await decideCurrent(engine, db, runId, "approved");
		});
		expect(await runRow(db, runId)).toMatchObject({ status: "succeeded" });
	});

	it("fires a step deadline that passed while no engine was running", async () => {
		const runId = await withEngine((engine) => start(engine, twoTasks(uniqueKey("deadline"), 1)));
		await new Promise((r) => setTimeout(r, 1_500));

		await withEngine(() =>
			waitFor(async () => (await steps(db, runId)).length === 2 && (await steps(db, runId))),
		);
		const [first, retry] = await steps(db, runId);
		expect(first).toMatchObject({ status: "failed", error: "deadline of 1s exceeded" });
		expect(retry).toMatchObject({ step_key: "first", attempt: 2, status: "queued" });
	});

	it("rolls back the whole transition, job included, when it fails part-way", async () => {
		await withEngine(async (engine) => {
			const runId = await start(engine, twoTasks(uniqueKey("atomic")));
			const first = await currentStep(db, runId);
			const eventsBefore = await eventTypes(db, runId);

			// The audit row is the last write of a transition, after the next step's job is sent.
			await db.query(`
				create or replace function test_fail_audit() returns trigger language plpgsql as $$
				begin raise exception 'injected failure'; end $$`);
			await db.query(`
				create trigger test_fail_audit before insert on audit_event for each row
				when (new.data->>'runId' = '${runId}') execute function test_fail_audit()`);
			try {
				await expect(
					engine.runs.completeStep(first.id, { outcome: "done" }, worker),
				).rejects.toMatchObject({
					cause: { message: "injected failure" },
				});
			} finally {
				await db.query("drop trigger test_fail_audit on audit_event");
			}

			expect(await steps(db, runId)).toMatchObject([{ id: first.id, status: "queued" }]);
			expect(await runRow(db, runId)).toMatchObject({ current_step_key: "first" });
			expect(await eventTypes(db, runId)).toEqual(eventsBefore);
			const { rows: jobs } = await db.query(
				"select id from pgboss.job where name = 'agent_task' and data->>'runId' = $1",
				[runId],
			);
			expect(jobs).toEqual([{ id: first.id }]);

			// The same delivery succeeds once the fault is gone.
			expect(await engine.runs.completeStep(first.id, { outcome: "done" }, worker)).toEqual({
				applied: true,
			});
			expect(await currentStep(db, runId)).toMatchObject({ step_key: "second", status: "queued" });
		});
	});
});

describe("duplicate delivery", () => {
	it("applies a repeated completion once", async () => {
		await withEngine(async (engine) => {
			const runId = await start(engine, twoTasks(uniqueKey("dup")));
			const first = await currentStep(db, runId);
			const results = await Promise.all([
				engine.runs.completeStep(first.id, { outcome: "done" }, worker),
				engine.runs.completeStep(first.id, { outcome: "done" }, worker),
			]);
			expect(results.filter((r) => r.applied)).toHaveLength(1);
			expect(await engine.runs.completeStep(first.id, { outcome: "done" }, worker)).toMatchObject({
				applied: false,
			});
			expect(await steps(db, runId)).toMatchObject([
				{ step_key: "first", status: "succeeded" },
				{ step_key: "second", status: "queued" },
			]);
		});
	});

	it("ignores a late failure and a late deadline for a finished step", async () => {
		await withEngine(async (engine) => {
			const runId = await start(engine, twoTasks(uniqueKey("late"), 1));
			const first = await currentStep(db, runId);
			await engine.runs.completeStep(first.id, { outcome: "done" }, worker);
			expect(await engine.runs.failStep(first.id, { error: "late" }, worker)).toMatchObject({
				applied: false,
			});

			// first's deadline job fires; second's deadline then retries second, nothing else.
			const second = (await currentStep(db, runId)).id;
			await waitFor(async () => (await steps(db, runId)).length === 3);
			expect(await steps(db, runId)).toMatchObject([
				{ id: first.id, status: "succeeded", error: null },
				{ id: second, step_key: "second", status: "failed" },
				{ step_key: "second", attempt: 2 },
			]);
		});
	});
});

describe("retries", () => {
	it("retries after a backoff, then fails the run when retries run out", async () => {
		await withEngine(async (engine) => {
			const runId = await start(engine, twoTasks(uniqueKey("retry")));
			const attempt1 = await currentStep(db, runId);
			await engine.runs.failStep(attempt1.id, { error: "tool crashed" }, worker);

			const attempt2 = await currentStep(db, runId);
			expect(attempt2).toMatchObject({ step_key: "first", attempt: 2, status: "queued" });
			const job = await agentJob(db, attempt2.id);
			expect(job?.start_after.getTime()).toBeGreaterThan(Date.now());

			await engine.runs.failStep(attempt2.id, { error: "tool crashed again" }, worker);
			expect(await runRow(db, runId)).toMatchObject({
				status: "failed",
				error: 'step "first" failed after 2 attempt(s): tool crashed again',
			});
			expect(await steps(db, runId)).toHaveLength(2);
			expect(await eventTypes(db, runId)).toEqual([
				"run.created",
				"step.entered",
				"step.failed",
				"step.retry_scheduled",
				"step.failed",
				"run.failed",
			]);
		});
	});

	it("does not retry a failure marked non-retryable", async () => {
		await withEngine(async (engine) => {
			const runId = await start(engine, twoTasks(uniqueKey("fatal")));
			await engine.runs.failStep(
				(await currentStep(db, runId)).id,
				{ error: "bad", retryable: false },
				worker,
			);
			expect(await runRow(db, runId)).toMatchObject({ status: "failed" });
		});
	});
});
