import type pg from "pg";
import type { WorkflowEngine } from "../src/index.ts";
import { operator } from "./helpers.ts";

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
