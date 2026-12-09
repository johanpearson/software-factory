import type { WorkflowDefinition } from "@factory/contracts";
import { stepRun, workflowRun } from "@factory/db";
import { and, desc, eq, gte } from "drizzle-orm";
import type { Db, EngineContext } from "./context.ts";
import { definitionById } from "./definition-lookup.ts";
import { NotFoundError } from "./errors.ts";
import type { CurrentStep, RunState, RunStatus, StepStatus } from "./reducer.ts";

export interface LockedRun {
	def: WorkflowDefinition;
	run: RunState;
}

interface StepOfRun {
	runId: string;
	stepKey: string;
	/** Only attempts created at or after this time count; used to scope branches to one visit. */
	since?: Date;
}

/** The latest attempt of a step, with how many failed attempts directly precede it. */
async function latestAttempt(db: Db, step: StepOfRun): Promise<CurrentStep | null> {
	const attempts = await db
		.select({ id: stepRun.id, attempt: stepRun.attempt, status: stepRun.status })
		.from(stepRun)
		.where(
			and(
				eq(stepRun.runId, step.runId),
				eq(stepRun.stepKey, step.stepKey),
				step.since ? gte(stepRun.createdAt, step.since) : undefined,
			),
		)
		.orderBy(desc(stepRun.attempt));
	const [latest, ...earlier] = attempts;
	if (!latest) return null;
	// Retries of this visit are the failed attempts directly before the latest one.
	// A paused attempt is neither a failure nor the end of the streak.
	const settled = earlier.filter((a) => a.status !== "paused");
	const firstNonFailed = settled.findIndex((a) => a.status !== "failed");
	return {
		id: latest.id,
		stepKey: step.stepKey,
		attempt: latest.attempt,
		status: latest.status as StepStatus,
		priorFailures: firstNonFailed === -1 ? settled.length : firstNonFailed,
	};
}

/** The branches of the parallel step the run is on, as far as this visit has started them. */
async function branchesOf(
	db: Db,
	def: WorkflowDefinition,
	runId: string,
	owner: CurrentStep | null,
): Promise<CurrentStep[]> {
	const step = owner && def.steps[owner.stepKey];
	if (!owner || step?.type !== "parallel") return [];
	const [row] = await db
		.select({ createdAt: stepRun.createdAt })
		.from(stepRun)
		.where(eq(stepRun.id, owner.id));
	const started = await Promise.all(
		step.branches.map((stepKey) => latestAttempt(db, { runId, stepKey, since: row?.createdAt })),
	);
	return started.filter((b): b is CurrentStep => b !== null);
}

/** Locks the run row, so transitions on one run are serialised, and loads its state. */
export async function lockRun(ctx: EngineContext, db: Db, runId: string): Promise<LockedRun> {
	const [run] = await db.select().from(workflowRun).where(eq(workflowRun.id, runId)).for("update");
	if (!run) throw new NotFoundError(`no run ${runId}`);
	const def = await definitionById(ctx, db, run.definitionId);
	const current = run.currentStepKey
		? await latestAttempt(db, { runId, stepKey: run.currentStepKey })
		: null;
	const branches = await branchesOf(db, def, runId, current);
	return { def, run: { status: run.status as RunStatus, current, branches } };
}
