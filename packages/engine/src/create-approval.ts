import type { ApprovalView, CreateApprovalRequest } from "@factory/contracts";
import { approval } from "@factory/db";
import { eq } from "drizzle-orm";
import { loadApprovals } from "./approval-loading.ts";
import { bindArtefacts } from "./artefact-binding.ts";
import { assertConfiguredRepos } from "./artefact-repos.ts";
import { audit } from "./audit.ts";
import type { Actor, EngineContext, Tx } from "./context.ts";
import { event } from "./run-event.ts";
import { lockRun } from "./run-state.ts";

/**
 * Requests an approval that no workflow step created, such as a worker escalation or a
 * budget check. Approval steps in a workflow are created by the engine itself.
 */
export async function createApproval(
	ctx: EngineContext,
	tx: Tx,
	input: CreateApprovalRequest,
	actor: Actor,
): Promise<ApprovalView> {
	const { db } = tx;
	assertConfiguredRepos(ctx.artefactRepos, input.artefacts);
	if (input.runId) await lockRun(ctx, db, input.runId);
	const [created] = await db
		.insert(approval)
		.values({
			kind: input.kind,
			risk: input.risk,
			requestedAction: input.requestedAction,
			reason: input.reason,
			diffSummary: input.diffSummary,
			riskNotes: input.riskNotes,
			runId: input.runId,
			expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
		})
		.returning({ id: approval.id });
	if (!created) throw new Error("approval insert returned nothing");
	await bindArtefacts(db, created.id, input.artefacts);
	if (input.runId) {
		await event(db, {
			runId: input.runId,
			stepRunId: null,
			type: "approval.requested",
			payload: { approvalId: created.id },
		});
	}
	await audit(db, actor, {
		action: "approval.requested",
		subjectType: "approval",
		subjectId: created.id,
		data: { kind: input.kind, risk: input.risk },
	});
	const [view] = await loadApprovals(db, eq(approval.id, created.id));
	if (!view) throw new Error("created approval not found");
	return view;
}
