import type { ApprovalView, BoundArtefact, DecideApprovalRequest } from "@factory/contracts";
import type { approval } from "@factory/db";
import type { assessmentToApply } from "./assessment-to-apply.ts";
import type { Actor } from "./context.ts";

export type DecisionResult =
	| { result: "decided"; approval: ApprovalView }
	| { result: "invalidated"; approval: ApprovalView; replacement: ApprovalView }
	| { result: "not_decided"; reason: string };

export type ApprovalRow = typeof approval.$inferSelect;

/** An artefact bound to an approval, and what it is now. */
export interface CurrentArtefact {
	ref: BoundArtefact;
	nowHash: string;
	nowCommitSha: string | undefined;
}

/** One decision in flight: what the operator chose, and what was checked before the transaction. */
export interface Decision {
	approvalId: string;
	input: DecideApprovalRequest;
	actor: Actor;
	bound: CurrentArtefact[];
	assessment: Awaited<ReturnType<typeof assessmentToApply>>;
}

export function isChanged(artefact: CurrentArtefact): boolean {
	return artefact.nowHash !== artefact.ref.contentHash;
}
