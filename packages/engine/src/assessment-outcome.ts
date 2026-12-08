import type { DecideApprovalRequest } from "@factory/contracts";
import { idea } from "@factory/db";
import { and, eq } from "drizzle-orm";
import type { assessmentToApply } from "./assessment-to-apply.ts";
import { audit } from "./audit.ts";
import type { Actor, Db } from "./context.ts";

export interface AssessmentOutcome {
	runId: string;
	approvalId: string;
	decision: DecideApprovalRequest["decision"];
	assessment: NonNullable<Awaited<ReturnType<typeof assessmentToApply>>>;
	now: Date;
}

/**
 * Copies the operator's decision on an assessment to its idea. Runs in the decision's
 * transaction, so the idea and the approval cannot disagree.
 */
export async function applyAssessmentOutcome(
	db: Db,
	outcome: AssessmentOutcome,
	actor: Actor,
): Promise<void> {
	const status = outcome.decision === "approved" ? "accepted" : "rejected";
	const verdict = outcome.assessment.front?.verdict ?? null;
	const score = outcome.assessment.front?.score ?? null;
	const [changed] = await db
		.update(idea)
		.set({ status, verdict, score, updatedAt: outcome.now })
		.where(and(eq(idea.assessmentRunId, outcome.runId), eq(idea.status, "assessing")))
		.returning({ id: idea.id });
	if (!changed) return;
	await audit(db, actor, {
		action: "idea.assessed",
		subjectType: "idea",
		subjectId: changed.id,
		data: { approvalId: outcome.approvalId, status, verdict, score },
	});
}
