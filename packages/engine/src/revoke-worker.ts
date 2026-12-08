import { worker } from "@factory/db";
import { and, eq, isNull } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, Db, EngineContext } from "./context.ts";
import { NotFoundError } from "./errors.ts";
import { endLeaseWithFailure } from "./lease-end.ts";
import { requireOperator } from "./permissions.ts";
import { transaction } from "./unit-of-work.ts";

/** Marks the worker revoked and audits it. An already revoked worker is left alone. */
async function blockToken(ctx: EngineContext, db: Db, workerId: string, actor: Actor) {
	const revoked = await db
		.update(worker)
		.set({ revokedAt: ctx.now() })
		.where(and(eq(worker.id, workerId), isNull(worker.revokedAt)))
		.returning({ id: worker.id });
	if (revoked.length > 0) {
		await audit(db, actor, {
			action: "worker.revoked",
			subjectType: "worker",
			subjectId: workerId,
			data: {},
		});
		return;
	}
	const [existing] = await db.select({ id: worker.id }).from(worker).where(eq(worker.id, workerId));
	if (!existing) throw new NotFoundError(`no worker ${workerId}`);
}

/**
 * Blocks the worker's token and takes back its leases; each step is retried under its retry
 * policy. The token is blocked first and in its own transaction, so it stops working at once.
 */
export async function revokeWorker(
	ctx: EngineContext,
	workerId: string,
	actor: Actor,
): Promise<void> {
	requireOperator(actor, "revoke workers");
	await transaction(ctx, ({ db }) => blockToken(ctx, db, workerId, actor));
	const live = await ctx.pool.query<{ step_run_id: string }>(
		"select step_run_id from job_lease where worker_id = $1 and ended_at is null",
		[workerId],
	);
	for (const row of live.rows) {
		await endLeaseWithFailure(ctx, {
			stepRunId: row.step_run_id,
			reason: "revoked",
			error: "worker was revoked",
			shouldEnd: () => true,
		});
	}
}
