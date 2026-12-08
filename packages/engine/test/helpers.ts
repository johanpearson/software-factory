import { randomUUID } from "node:crypto";
import type { WorkflowDefinitionInput } from "@factory/contracts";
import pg from "pg";
import { inject } from "vitest";
import { type Actor, WorkflowEngine } from "../src/index.ts";

export const ownerUrl = () => inject("ownerUrl");
export const operator: Actor = { type: "operator", id: "operator" };
export const worker: Actor = { type: "worker", id: "test-worker" };

export const appRoleUrl = () => inject("appUrl");

export async function startEngine(): Promise<WorkflowEngine> {
	const engine = new WorkflowEngine({
		connectionString: appRoleUrl(),
		pollingIntervalSeconds: 0.5,
	});
	await engine.start();
	return engine;
}

/** Owner connection for assertions and fault injection. */
export async function ownerClient(): Promise<pg.Client> {
	const client = new pg.Client({ connectionString: ownerUrl() });
	await client.connect();
	return client;
}

/** Definitions share one database across test files, so every key is unique. */
export const uniqueKey = (name: string) => `test.${name}.${randomUUID().slice(0, 8)}`;

export function draftReviewDefinition(key: string, version = 1) {
	return {
		key,
		version,
		start: "draft",
		steps: {
			draft: {
				type: "agent_task",
				role: "product_manager",
				instructions: "Draft the brief.",
				retry: { max: 1, backoffSeconds: 1 },
				next: [{ to: "review" }],
			},
			review: {
				type: "approval",
				kind: "stage_gate",
				risk: "medium",
				requestedAction: "Approve the brief",
				reason: "Stage gate",
				next: [
					{ when: { outcome: "approved" }, to: "$succeed" },
					{ when: { outcome: "changes_requested" }, to: "draft" },
					{ when: { outcome: "rejected" }, to: "$reject" },
				],
			},
		},
	} satisfies WorkflowDefinitionInput;
}

export interface StepRow {
	id: string;
	step_key: string;
	attempt: number;
	status: string;
	error: string | null;
}

export async function steps(db: pg.Client, runId: string): Promise<StepRow[]> {
	const { rows } = await db.query<StepRow>(
		"select id, step_key, attempt, status, error from step_run where run_id = $1 order by created_at, attempt",
		[runId],
	);
	return rows;
}

export async function currentStep(db: pg.Client, runId: string): Promise<StepRow> {
	const all = await steps(db, runId);
	const last = all.at(-1);
	if (!last) throw new Error(`run ${runId} has no steps`);
	return last;
}

export async function runRow(db: pg.Client, runId: string) {
	const { rows } = await db.query<{
		status: string;
		current_step_key: string;
		error: string | null;
	}>("select status, current_step_key, error from workflow_run where id = $1", [runId]);
	if (!rows[0]) throw new Error(`no run ${runId}`);
	return rows[0];
}

export async function eventTypes(db: pg.Client, runId: string): Promise<string[]> {
	const { rows } = await db.query<{ type: string }>(
		"select type from run_event where run_id = $1 order by id",
		[runId],
	);
	return rows.map((r) => r.type);
}

export async function agentJob(db: pg.Client, stepRunId: string) {
	const { rows } = await db.query<{ state: string; start_after: Date }>(
		"select state, start_after from pgboss.job where name = 'agent_task' and id = $1",
		[stepRunId],
	);
	return rows[0];
}

export async function waitFor<T>(
	probe: () => Promise<T | undefined | false>,
	{ timeoutMs = 15_000, intervalMs = 200 } = {},
): Promise<T> {
	const until = Date.now() + timeoutMs;
	for (;;) {
		const value = await probe();
		if (value) return value;
		if (Date.now() > until) throw new Error("condition not met in time");
		await new Promise((r) => setTimeout(r, intervalMs));
	}
}

/** Decides the pending approval of a run's current step, the way the operator does. */
export async function decideCurrent(
	engine: WorkflowEngine,
	db: pg.Client,
	runId: string,
	decision: "approved" | "rejected" | "changes_requested",
) {
	const step = await currentStep(db, runId);
	const { rows } = await db.query<{ id: string }>(
		"select id from approval where step_run_id = $1 and status = 'pending'",
		[step.id],
	);
	if (!rows[0]) throw new Error(`no pending approval for run ${runId}`);
	return engine.approvals.decide(rows[0].id, { decision, reason: "test" }, operator);
}

/** Registers the draft-review definition under a fresh key and starts a run on it. */
export async function startDraftReviewRun(
	engine: WorkflowEngine,
	name: string,
): Promise<{ key: string; runId: string }> {
	const key = uniqueKey(name);
	await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
	const { runId } = await engine.runs.start({ definitionKey: key }, operator);
	return { key, runId };
}
