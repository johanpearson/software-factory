import { jobLease } from "@factory/db";
import { and, eq, isNull } from "drizzle-orm";
import type { Db, EngineContext } from "./context.ts";
import { LeaseLostError } from "./errors.ts";

export interface LeaseHolder {
	stepRunId: string;
	workerId: string;
}

/**
 * Locks the step's live lease and checks it belongs to this worker and has not run out.
 * An expired-but-unswept lease counts as lost: the sweep is about to requeue the step, and
 * accepting a late result would race it.
 */
function isHeldBy(
	lease: { workerId: string; expiresAt: Date } | undefined,
	holder: LeaseHolder,
	now: Date,
) {
	return lease !== undefined && lease.workerId === holder.workerId && lease.expiresAt > now;
}

export async function liveLease(ctx: EngineContext, db: Db, holder: LeaseHolder) {
	const [lease] = await db
		.select()
		.from(jobLease)
		.where(and(eq(jobLease.stepRunId, holder.stepRunId), isNull(jobLease.endedAt)))
		.for("update");
	if (!lease || !isHeldBy(lease, holder, ctx.now())) {
		throw new LeaseLostError("no live lease for this worker on that step");
	}
	return lease;
}
