// A worker reports how its attempt ended; the engine decides what happens next.

import type { JobResult } from "@factory/contracts";
import { refuseUnconfiguredRepos } from "./artefact-repos.ts";
import { type Actor, AGENT_TASK_QUEUE, type CommandResult, type EngineContext } from "./context.ts";
import { endLease, type LeaseEndReason } from "./lease-end.ts";
import { liveLease } from "./lease-guard.ts";
import { recordCompletion } from "./record-completion.ts";
import { checkReportedArtefacts } from "./reported-artefacts.ts";
import { engineEventFor } from "./step-event-for.ts";
import { applyStepEvent } from "./step-events.ts";
import { findRunId } from "./step-run-owner.ts";
import { transaction } from "./unit-of-work.ts";

const LEASE_END_REASON = {
	completed: "completed",
	failed: "failed",
	cancelled: "cancelled",
	paused: "paused",
} as const satisfies Record<JobResult["status"], LeaseEndReason>;

export async function finishJob(
	ctx: EngineContext,
	holder: { stepRunId: string; workerId: string },
	result: JobResult,
): Promise<CommandResult> {
	const { stepRunId, workerId } = holder;
	const actor: Actor = { type: "worker", id: workerId };
	return transaction(ctx, async (tx) => {
		const lease = await liveLease(ctx, tx.db, holder);
		const reported = refuseUnconfiguredRepos(
			ctx.artefactRepos,
			await checkReportedArtefacts(tx.db, stepRunId, result),
		);
		const ownerRunId = await findRunId(tx.db, stepRunId);
		const applied = await applyStepEvent(ctx, tx, {
			stepRunId,
			actor,
			event: engineEventFor(stepRunId, reported, ctx.now()),
			beforeApply: async () => {
				if (ownerRunId) await recordCompletion(tx, { runId: ownerRunId, stepRunId }, reported);
			},
		});
		await endLease(tx.db, {
			leaseId: lease.id,
			now: ctx.now(),
			reason: LEASE_END_REASON[reported.status],
		});
		await ctx.boss.complete(AGENT_TASK_QUEUE, lease.jobId, null, tx.queue);
		return applied;
	});
}
