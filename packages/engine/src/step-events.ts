import { audit } from "./audit.ts";
import { type Actor, type CommandResult, type EngineContext, SYSTEM, type Tx } from "./context.ts";
import type { EngineEvent } from "./reducer.ts";
import { requireRunId } from "./step-run-owner.ts";
import { transition } from "./transition.ts";

export interface StepEventRequest {
	stepRunId: string;
	event: EngineEvent;
	actor: Actor;
	/** True only for the approval decision path. */
	decidesApproval?: boolean;
	/** Runs in the same transaction once the event is known to apply, before it does. */
	beforeApply?: () => Promise<void>;
}

/** An event about one step run: a result, a failure, a pause, a deadline or a cancel ack. */
export async function applyStepEvent(
	ctx: EngineContext,
	tx: Tx,
	request: StepEventRequest,
): Promise<CommandResult> {
	const runId = await requireRunId(tx.db, request.stepRunId);
	const result = await transition(ctx, tx, {
		runId,
		event: request.event,
		stepRunId: request.stepRunId,
		decidesApproval: request.decidesApproval,
		beforeApply: request.beforeApply,
	});
	if (result.applied && request.actor !== SYSTEM) {
		await audit(tx.db, request.actor, {
			action: `step_run.${request.event.type}`,
			subjectType: "step_run",
			subjectId: request.stepRunId,
			data: { runId },
		});
	}
	return result;
}
