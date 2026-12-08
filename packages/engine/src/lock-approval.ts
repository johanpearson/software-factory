import { approval } from "@factory/db";
import { eq } from "drizzle-orm";
import type { EngineContext, Tx } from "./context.ts";
import { NotFoundError } from "./errors.ts";
import { lockRun } from "./run-state.ts";

/** Locks the approval, taking the run row first so the lock order matches every run command. */
export async function lockApproval(ctx: EngineContext, tx: Tx, approvalId: string) {
	const [head] = await tx.db
		.select({ runId: approval.runId })
		.from(approval)
		.where(eq(approval.id, approvalId));
	if (!head) throw new NotFoundError(`no approval ${approvalId}`);
	if (head.runId) await lockRun(ctx, tx.db, head.runId);
	const [row] = await tx.db
		.select()
		.from(approval)
		.where(eq(approval.id, approvalId))
		.for("update");
	if (!row) throw new NotFoundError(`no approval ${approvalId}`);
	return row;
}
