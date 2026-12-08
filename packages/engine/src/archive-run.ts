import { workflowRun } from "@factory/db";
import { eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, CommandResult, EngineContext, Tx } from "./context.ts";
import { NotFoundError, RunStateError } from "./errors.ts";
import { requireOperator } from "./permissions.ts";
import { isTerminalRun } from "./reducer.ts";

/**
 * Hides a finished run from the run list and the overview. The run, its events and its usage
 * stay: `run_event` and `audit_event` are append-only, so a run cannot be deleted.
 */
export async function archiveRun(
	ctx: EngineContext,
	tx: Tx,
	runId: string,
	actor: Actor,
): Promise<CommandResult> {
	requireOperator(actor, "archive runs");
	const { db } = tx;
	const [run] = await db
		.select({ status: workflowRun.status, archivedAt: workflowRun.archivedAt })
		.from(workflowRun)
		.where(eq(workflowRun.id, runId))
		.for("update");
	if (!run) throw new NotFoundError(`no run ${runId}`);
	if (!isTerminalRun(run.status)) {
		throw new RunStateError(`run is ${run.status}; only a finished run can be archived`);
	}
	if (run.archivedAt) return { applied: false, reason: "run is already archived" };
	await db.update(workflowRun).set({ archivedAt: ctx.now() }).where(eq(workflowRun.id, runId));
	await audit(db, actor, {
		action: "workflow_run.archived",
		subjectType: "workflow_run",
		subjectId: runId,
		data: { status: run.status },
	});
	return { applied: true };
}
