import type { WorkflowDefinition } from "@factory/contracts";
import { stepRun, workflowRun } from "@factory/db";
import { and, desc, eq } from "drizzle-orm";
import type { Db, EngineContext } from "./context.ts";
import { definitionById } from "./definition-lookup.ts";
import { NotFoundError } from "./errors.ts";
import type { CurrentStep, RunState, RunStatus, StepStatus } from "./reducer.ts";

export interface LockedRun {
	def: WorkflowDefinition;
	run: RunState;
}

interface RunRow {
	id: string;
	currentStepKey: string | null;
}

/** The step the run is on, with how many failed attempts directly precede the latest one. */
async function currentStepOf(db: Db, row: RunRow): Promise<CurrentStep | null> {
	if (!row.currentStepKey) return null;
	const attempts = await db
		.select({ id: stepRun.id, attempt: stepRun.attempt, status: stepRun.status })
		.from(stepRun)
		.where(and(eq(stepRun.runId, row.id), eq(stepRun.stepKey, row.currentStepKey)))
		.orderBy(desc(stepRun.attempt));
	const [latest, ...earlier] = attempts;
	if (!latest) return null;
	// Retries of this visit are the failed attempts directly before the latest one.
	// A paused attempt is neither a failure nor the end of the streak.
	const settled = earlier.filter((a) => a.status !== "paused");
	const firstNonFailed = settled.findIndex((a) => a.status !== "failed");
	return {
		id: latest.id,
		stepKey: row.currentStepKey,
		attempt: latest.attempt,
		status: latest.status as StepStatus,
		priorFailures: firstNonFailed === -1 ? settled.length : firstNonFailed,
	};
}

/** Locks the run row, so transitions on one run are serialised, and loads its state. */
export async function lockRun(ctx: EngineContext, db: Db, runId: string): Promise<LockedRun> {
	const [run] = await db.select().from(workflowRun).where(eq(workflowRun.id, runId)).for("update");
	if (!run) throw new NotFoundError(`no run ${runId}`);
	const def = await definitionById(ctx, db, run.definitionId);
	const current = await currentStepOf(db, run);
	return { def, run: { status: run.status as RunStatus, current } };
}
