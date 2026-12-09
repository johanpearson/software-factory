import type { DecideApprovalRequest } from "@factory/contracts";
import { product } from "@factory/db";
import { and, eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, Db } from "./context.ts";

export interface ProductOutcome {
	runId: string;
	approvalId: string;
	decision: DecideApprovalRequest["decision"];
	now: Date;
}

// Approve defines the product; reject sends it back to draft. Asking for changes leaves it
// defining, because the run goes back to the PRD step.
const STATUS_AFTER = { approved: "defined", rejected: "draft" } as const;

/**
 * Copies the operator's decision on a product.define gate to its product. Runs in the decision's
 * transaction, so the product and the approval cannot disagree. Does nothing for any other run.
 */
export async function applyProductOutcome(
	db: Db,
	outcome: ProductOutcome,
	actor: Actor,
): Promise<void> {
	if (outcome.decision === "changes_requested") return;
	const status = STATUS_AFTER[outcome.decision];
	const [changed] = await db
		.update(product)
		.set({ status, updatedAt: outcome.now })
		.where(and(eq(product.defineRunId, outcome.runId), eq(product.status, "defining")))
		.returning({ id: product.id });
	if (!changed) return;
	await audit(db, actor, {
		action: "product.defined",
		subjectType: "product",
		subjectId: changed.id,
		data: { approvalId: outcome.approvalId, status },
	});
}
