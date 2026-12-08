// Ending a lease, and the sweep that ends the ones whose worker went quiet.
//
// Lock order everywhere: job_lease row first, then the run row. Paths that only know the run
// (cancel, deadline) never touch lease rows, so the two orders cannot cross.

import { jobLease, type leaseEndReasons } from "@factory/db";
import { and, eq, isNull } from "drizzle-orm";
import { audit } from "./audit.ts";
import { AGENT_TASK_QUEUE, type Db, type EngineContext, SYSTEM, type Tx } from "./context.ts";
import { event } from "./run-event.ts";
import { applyStepEvent } from "./step-events.ts";
import { findRunId } from "./step-run-owner.ts";
import { transaction } from "./unit-of-work.ts";

export type LeaseEndReason = (typeof leaseEndReasons)[number];

export function endLease(db: Db, end: { leaseId: string; now: Date; reason: LeaseEndReason }) {
	return db
		.update(jobLease)
		.set({ endedAt: end.now, endReason: end.reason })
		.where(eq(jobLease.id, end.leaseId));
}

export interface LeaseFailure {
	stepRunId: string;
	reason: "expired" | "revoked";
	error: string;
	/** Re-checked under the lock: a heartbeat may have extended the lease meanwhile. */
	shouldEnd: (lease: { expiresAt: Date }) => boolean;
}

async function recordLeaseEnd(tx: Tx, failure: LeaseFailure, workerId: string): Promise<void> {
	const { stepRunId, reason } = failure;
	const runId = await findRunId(tx.db, stepRunId);
	if (runId) {
		await event(tx.db, {
			runId,
			stepRunId,
			type: `step.lease_${reason}`,
			payload: { workerId },
		});
	}
	await audit(tx.db, SYSTEM, {
		action: `job_lease.${reason}`,
		subjectType: "step_run",
		subjectId: stepRunId,
		data: { workerId },
	});
}

/** Ends a live lease and fails its step as retryable, in one transaction. */
export function endLeaseWithFailure(ctx: EngineContext, failure: LeaseFailure): Promise<boolean> {
	const { stepRunId } = failure;
	return transaction(ctx, async (tx) => {
		const [lease] = await tx.db
			.select()
			.from(jobLease)
			.where(and(eq(jobLease.stepRunId, stepRunId), isNull(jobLease.endedAt)))
			.for("update");
		if (!lease || !failure.shouldEnd(lease)) return false;
		await applyStepEvent(ctx, tx, {
			stepRunId,
			actor: SYSTEM,
			event: { type: "step_failed", stepRunId, error: failure.error, retryable: true },
		});
		await endLease(tx.db, { leaseId: lease.id, now: ctx.now(), reason: failure.reason });
		await ctx.boss.complete(AGENT_TASK_QUEUE, lease.jobId, null, tx.queue);
		await recordLeaseEnd(tx, failure, lease.workerId);
		return true;
	});
}

/**
 * Requeues steps whose worker stopped heartbeating, under each step's retry policy. Runs on a
 * timer; also callable directly. Returns how many leases it expired.
 */
export async function expireLeases(ctx: EngineContext): Promise<number> {
	const due = await ctx.pool.query<{ step_run_id: string }>(
		"select step_run_id from job_lease where ended_at is null and expires_at <= $1",
		[ctx.now()],
	);
	let expired = 0;
	for (const row of due.rows) {
		try {
			const ended = await endLeaseWithFailure(ctx, {
				stepRunId: row.step_run_id,
				reason: "expired",
				error: "lease expired: the worker stopped heartbeating",
				shouldEnd: (lease) => lease.expiresAt <= ctx.now(),
			});
			if (ended) expired++;
		} catch (err) {
			ctx.logger.error({ err, stepRunId: row.step_run_id }, "could not expire lease");
		}
	}
	return expired;
}
