import { audit } from "./audit.ts";
import type { Actor, CommandResult, EngineContext, Tx } from "./context.ts";
import { event } from "./run-event.ts";
import { transition } from "./transition.ts";

/**
 * Cancels a run. A step a worker holds must stop cooperatively: the run waits in `cancelling`
 * until the worker acknowledges, or the step's deadline passes.
 */
export async function cancelRun(
	ctx: EngineContext,
	tx: Tx,
	request: { runId: string; reason: string },
	actor: Actor,
): Promise<CommandResult> {
	const { runId, reason } = request;
	const result = await transition(ctx, tx, {
		runId,
		event: { type: "cancel_requested", reason },
		beforeApply: async () => {
			await event(tx.db, {
				runId,
				stepRunId: null,
				type: "run.cancel_requested",
				payload: { reason },
			});
		},
	});
	if (result.applied) {
		await audit(tx.db, actor, {
			action: "workflow_run.cancel_requested",
			subjectType: "workflow_run",
			subjectId: runId,
			data: { reason },
		});
	}
	return result;
}
