import type { HeartbeatResponse } from "@factory/contracts";
import { jobLease, stepRun, workflowRun } from "@factory/db";
import { eq } from "drizzle-orm";
import type { EngineContext } from "./context.ts";
import { LeaseLostError } from "./errors.ts";
import { endLease } from "./lease-end.ts";
import { liveLease } from "./lease-guard.ts";
import { touchWorker } from "./touch-worker.ts";
import { transaction } from "./unit-of-work.ts";

/**
 * Extends the lease. Not audited: it changes only the lease row, and one entry per beat would
 * bury the audit log. Throws {@link LeaseLostError} if the lease is gone or the step is no
 * longer running (deadline reached), after ending the lease so it is not left dangling.
 */
export async function heartbeat(
	ctx: EngineContext,
	holder: { stepRunId: string; workerId: string },
): Promise<HeartbeatResponse> {
	await touchWorker(ctx, holder.workerId);
	const result = await transaction(ctx, async ({ db }) => {
		const lease = await liveLease(ctx, db, holder);
		const [row] = await db
			.select({ stepStatus: stepRun.status, runStatus: workflowRun.status })
			.from(stepRun)
			.innerJoin(workflowRun, eq(workflowRun.id, stepRun.runId))
			.where(eq(stepRun.id, holder.stepRunId));
		if (row?.stepStatus !== "running") {
			await endLease(db, { leaseId: lease.id, now: ctx.now(), reason: "expired" });
			return null;
		}
		const now = ctx.now();
		const leaseExpiresAt = new Date(now.getTime() + ctx.leaseSeconds * 1000);
		await db
			.update(jobLease)
			.set({ heartbeatAt: now, expiresAt: leaseExpiresAt })
			.where(eq(jobLease.id, lease.id));
		return {
			leaseExpiresAt: leaseExpiresAt.toISOString(),
			cancelRequested: row.runStatus === "cancelling",
		};
	});
	if (!result) throw new LeaseLostError("the step is no longer running");
	return result;
}
