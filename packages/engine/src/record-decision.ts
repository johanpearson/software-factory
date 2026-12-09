import { approval } from "@factory/db";
import { eq } from "drizzle-orm";
import type { ApprovalRow, Decision, DecisionResult } from "./approval-types.ts";
import { viewOf } from "./approval-view.ts";
import { applyAssessmentOutcome } from "./assessment-outcome.ts";
import { audit } from "./audit.ts";
import type { Db, EngineContext, Tx } from "./context.ts";
import { applyProductOutcome } from "./product-outcome.ts";
import { event } from "./run-event.ts";
import { applyStepEvent } from "./step-events.ts";

async function resumeStep(
	ctx: EngineContext,
	tx: Tx,
	stepRunId: string,
	decision: Decision,
): Promise<void> {
	const resumed = await applyStepEvent(ctx, tx, {
		stepRunId,
		actor: decision.actor,
		event: { type: "step_completed", stepRunId, outcome: decision.input.decision },
		decidesApproval: true,
	});
	// A pending approval always belongs to the live step (cancel withdraws it), so
	// not resuming means state is inconsistent: roll the decision back.
	if (!resumed.applied) {
		throw new Error(`approval ${decision.approvalId} could not resume its run`);
	}
}

/** The verdict the operator approved against, or null: approving a pursue verdict is not an override. */
function overriddenVerdict(decision: Decision): string | null {
	if (decision.input.decision !== "approved") return null;
	const verdict = decision.assessment?.front?.verdict;
	return verdict === "pursue" ? null : (verdict ?? null);
}

interface DecidedRun {
	runId: string;
	approvalId: string;
	now: Date;
}

/** Copies the decision to what the run is about: an idea being assessed, or a product being defined. */
async function applyOutcomes(db: Db, run: DecidedRun, decision: Decision): Promise<void> {
	const { assessment, actor, input } = decision;
	const outcome = { ...run, decision: input.decision };
	await applyProductOutcome(db, outcome, actor);
	if (assessment) await applyAssessmentOutcome(db, { ...outcome, assessment }, actor);
}

/** Writes the decision, copies its outcome to the idea or product, and resumes the step. */
export async function recordDecision(
	ctx: EngineContext,
	tx: Tx,
	row: ApprovalRow,
	decision: Decision,
): Promise<DecisionResult> {
	const { db } = tx;
	const { approvalId, input, actor } = decision;
	const now = new Date();
	const against = overriddenVerdict(decision);
	await db
		.update(approval)
		.set({
			status: input.decision,
			decisionReason: input.reason,
			approver: actor.id,
			decidedAt: now,
		})
		.where(eq(approval.id, approvalId));
	await audit(db, actor, {
		action: "approval.decided",
		subjectType: "approval",
		subjectId: approvalId,
		data: {
			decision: input.decision,
			reason: input.reason,
			runId: row.runId,
			// The approval decides and the verdict only recommends, so this is allowed; the audit
			// trail says it was done.
			...(against && { againstVerdict: against }),
		},
	});
	if (row.runId) {
		await event(db, {
			runId: row.runId,
			stepRunId: row.stepRunId,
			type: "approval.decided",
			payload: { approvalId, decision: input.decision },
		});
		await applyOutcomes(db, { runId: row.runId, approvalId, now }, decision);
	}
	if (row.stepRunId) await resumeStep(ctx, tx, row.stepRunId, decision);
	return { result: "decided", approval: await viewOf(tx, approvalId) };
}
