import { expireApproval } from "./approval-expiry.ts";
import { type Decision, type DecisionResult, isChanged } from "./approval-types.ts";
import type { EngineContext, Tx } from "./context.ts";
import { invalidate } from "./invalidate-approval.ts";
import { lockApproval } from "./lock-approval.ts";
import { recordDecision } from "./record-decision.ts";

export async function decideInTransaction(
	ctx: EngineContext,
	tx: Tx,
	decision: Decision,
): Promise<DecisionResult> {
	const row = await lockApproval(ctx, tx, decision.approvalId);
	if (row.status !== "pending") {
		return { result: "not_decided", reason: `approval is ${row.status}` };
	}
	if (row.expiresAt && row.expiresAt <= new Date()) {
		await expireApproval(tx.db, decision.approvalId);
		return { result: "not_decided", reason: "approval expired" };
	}
	if (decision.bound.some(isChanged)) return invalidate(tx, row, decision);
	return recordDecision(ctx, tx, row, decision);
}
