import { jobLease, stepRun } from "@factory/db";
import { eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { EngineContext, Tx } from "./context.ts";
import type { FetchedJob } from "./next-job.ts";
import { executionFor } from "./route-step.ts";
import { event } from "./run-event.ts";

/**
 * Moves the step to `running`, takes the lease and records both in the run log and the audit. The
 * `step.leased` event names the routed model, so the run page shows what ran.
 */
export async function startLease(ctx: EngineContext, tx: Tx, job: FetchedJob, workerId: string) {
	const now = ctx.now();
	const leaseExpiresAt = new Date(now.getTime() + ctx.leaseSeconds * 1000);
	const [stepRow] = await tx.db
		.update(stepRun)
		.set({ status: "running", startedAt: now, updatedAt: now })
		.where(eq(stepRun.id, job.stepRunId))
		.returning({ input: stepRun.input });
	const execution = executionFor(ctx, stepRow?.input);
	await tx.db.insert(jobLease).values({
		stepRunId: job.stepRunId,
		workerId,
		jobId: job.jobId,
		leasedAt: now,
		heartbeatAt: now,
		expiresAt: leaseExpiresAt,
	});
	await event(tx.db, {
		runId: job.runId,
		stepRunId: job.stepRunId,
		type: "step.leased",
		payload: { workerId, attempt: job.attempt, execution },
	});
	await audit(
		tx.db,
		{ type: "worker", id: workerId },
		{
			action: "job.leased",
			subjectType: "step_run",
			subjectId: job.stepRunId,
			data: { runId: job.runId, attempt: job.attempt },
		},
	);
	return { step: stepRow?.input, leaseExpiresAt, execution };
}
