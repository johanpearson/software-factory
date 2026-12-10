// The one place a run's state changes. Every command that moves a run calls transition(): it
// locks the run, asks the reducer what to do, and applies the decision in the caller's
// transaction, so the state change, its run_event rows and any job enqueue commit together.

import { workflowRun } from "@factory/db";
import { eq } from "drizzle-orm";
import { closeStepRun } from "./close-step.ts";
import type { CommandResult, EngineContext, Tx } from "./context.ts";
import { enterBranch, enterStep } from "./enter-step.ts";
import { ForbiddenError } from "./forbidden-error.ts";
import { type Decision, decide, type EngineEvent, type StepClosing } from "./reducer.ts";
import { releaseSubject } from "./release-subject.ts";
import { event } from "./run-event.ts";
import { type LockedRun, lockRun } from "./run-state.ts";

export interface TransitionRequest {
	runId: string;
	event: EngineEvent;
	/** The step run the event is about. Anything else than the run's current step is a late duplicate. */
	stepRunId?: string;
	/** True only for the approval decision path. */
	decidesApproval?: boolean;
	/** Runs in the same transaction once the event is known to apply, before it does. */
	beforeApply?: () => Promise<void>;
}

type Applied = Extract<Decision, { kind: "apply" }>;

interface ApplyRequest {
	locked: LockedRun;
	runId: string;
	decision: Applied;
	cause: EngineEvent["type"];
}

/** Why the event cannot apply to the run's current step, or null when it can. */
function staleStepReason(locked: LockedRun, request: TransitionRequest): string | null {
	if (request.stepRunId === undefined) return null;
	const { current, branches } = locked.run;
	if (![current, ...branches].some((s) => s?.id === request.stepRunId)) {
		return "not the current step run";
	}
	forbidApprovalShortcut(locked, request);
	return null;
}

/**
 * An approval step ends only through decideApproval. Without this, any caller of completeStep
 * could report "approved" and skip the operator.
 */
function forbidApprovalShortcut(locked: LockedRun, request: TransitionRequest): void {
	const stepKey = locked.run.current?.stepKey ?? "";
	const endsApprovalStep =
		request.event.type === "step_completed" && locked.def.steps[stepKey]?.type === "approval";
	if (endsApprovalStep && !request.decidesApproval) {
		throw new ForbiddenError("approval steps complete only through decideApproval");
	}
}

async function moveRun(ctx: EngineContext, tx: Tx, apply: ApplyRequest): Promise<void> {
	const { next } = apply.decision;
	const { runId } = apply;
	const now = new Date();
	switch (next.kind) {
		case "enter":
		case "enter_branch": {
			// A branch is started inside the parallel step; the run stays on that step.
			const start = next.kind === "enter" ? enterStep : enterBranch;
			await start(ctx, tx, {
				def: apply.locked.def,
				runId,
				stepKey: next.stepKey,
				delaySeconds: next.delaySeconds,
				retry: next.retry,
			});
			break;
		}
		case "cancelling":
			await tx.db
				.update(workflowRun)
				.set({ status: "cancelling", updatedAt: now })
				.where(eq(workflowRun.id, runId));
			break;
		case "end":
			await tx.db
				.update(workflowRun)
				.set({ status: next.status, error: next.error ?? null, finishedAt: now, updatedAt: now })
				.where(eq(workflowRun.id, runId));
			await event(tx.db, {
				runId,
				stepRunId: null,
				type: `run.${next.status}`,
				payload: { cause: apply.cause, error: next.error },
			});
			// Same transaction: the run and the idea or product it worked on cannot disagree.
			await releaseSubject(tx.db, { runId, status: next.status, now });
			break;
	}
}

/** The step runs the decision closes: the current one, then any others such as branches. */
function closingsOf({ locked, decision }: ApplyRequest): StepClosing[] {
	const { current } = locked.run;
	const { closeStep, closes = [] } = decision;
	return [...(closeStep && current ? [{ step: current, ...closeStep }] : []), ...closes];
}

async function applyDecision(ctx: EngineContext, tx: Tx, apply: ApplyRequest): Promise<void> {
	for (const { step, ...closing } of closingsOf(apply)) {
		const { locked, runId, cause } = apply;
		await closeStepRun(ctx, tx, { def: locked.def, runId, current: step, close: closing, cause });
	}
	await moveRun(ctx, tx, apply);
}

export async function transition(
	ctx: EngineContext,
	tx: Tx,
	request: TransitionRequest,
): Promise<CommandResult> {
	const locked = await lockRun(ctx, tx.db, request.runId);
	const stale = staleStepReason(locked, request);
	if (stale) return { applied: false, reason: stale };
	const decision = decide(locked.def, locked.run, request.event);
	if (decision.kind === "ignore") return { applied: false, reason: decision.reason };
	await request.beforeApply?.();
	await applyDecision(ctx, tx, {
		locked,
		runId: request.runId,
		decision,
		cause: request.event.type,
	});
	return { applied: true };
}
