// Records the operator's decision and resumes the run in one transaction (07 §4 rule 3).
//
// If a bound artefact's content changed since the request, nothing is decided: the approval is
// invalidated and a replacement is requested at the new content (rule 2). The content check runs
// just before the transaction, so a change in that window is not caught; the operator saw a
// specific hash, and the merge step re-verifies it at the point of effect.

import type { DecideApprovalRequest } from "@factory/contracts";
import { type DecisionResult, isChanged } from "./approval-types.ts";
import { assessmentToApply } from "./assessment-to-apply.ts";
import type { Actor, EngineContext } from "./context.ts";
import { currentArtefacts } from "./current-artefacts.ts";
import { decideInTransaction } from "./decide-in-transaction.ts";
import { ForbiddenError } from "./forbidden-error.ts";
import { transaction } from "./unit-of-work.ts";

/**
 * Only an operator may decide. The check lives here, not only at the HTTP edge, so no caller
 * inside the process (worker routes, agents, jobs) can decide by construction.
 */
export async function decideApproval(
	ctx: EngineContext,
	request: { approvalId: string; input: DecideApprovalRequest },
	actor: Actor,
): Promise<DecisionResult> {
	if (actor.type !== "operator") {
		throw new ForbiddenError(`${actor.type} actors cannot decide approvals`);
	}
	const { approvalId, input } = request;
	const bound = await currentArtefacts(ctx, approvalId, input.decision);
	// Before the transaction, like the resolver: it is a network call. Skipped when the content
	// changed, because that decision is not made; the replacement is decided on its own.
	const assessment = bound.some(isChanged)
		? null
		: await assessmentToApply(ctx.artefactReader, bound, input.decision);
	return transaction(ctx, (tx) =>
		decideInTransaction(ctx, tx, { approvalId, input, actor, bound, assessment }),
	);
}
