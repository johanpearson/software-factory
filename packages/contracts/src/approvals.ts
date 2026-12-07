import { z } from "zod";
import { approvalKinds, approvalOutcomes } from "./workflow.ts";

export const ArtefactRef = z.strictObject({
	type: z.string().min(1),
	repo: z.string().min(1),
	path: z.string().min(1),
	commitSha: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
	contentHash: z.string().min(1),
	/** The branch the commit was pushed to. Absent means the repository's default branch. */
	ref: z
		.string()
		.regex(/^[A-Za-z0-9._/-]{1,250}$/)
		.optional(),
});
export type ArtefactRef = z.infer<typeof ArtefactRef>;

export const CreateApprovalRequest = z.strictObject({
	kind: z.enum(approvalKinds),
	risk: z.enum(["low", "medium", "high"]),
	requestedAction: z.string().min(1),
	reason: z.string().min(1),
	diffSummary: z.string().optional(),
	riskNotes: z.array(z.string()).default([]),
	runId: z.uuid().optional(),
	expiresAt: z.iso.datetime().optional(),
	artefacts: z.array(ArtefactRef).default([]),
});
export type CreateApprovalRequest = z.infer<typeof CreateApprovalRequest>;

// A decision without a reason is not auditable (07 §4), so the reason is mandatory.
export const DecideApprovalRequest = z.strictObject({
	decision: z.enum(approvalOutcomes),
	reason: z.string().trim().min(1),
});
export type DecideApprovalRequest = z.infer<typeof DecideApprovalRequest>;

export const ListApprovalsQuery = z.strictObject({
	status: z
		.enum([
			"pending",
			"approved",
			"rejected",
			"changes_requested",
			"invalidated",
			"expired",
			"cancelled",
		])
		.optional(),
});
export type ListApprovalsQuery = z.infer<typeof ListApprovalsQuery>;

/** A recorded artefact. The id is what the content endpoint takes. */
export const BoundArtefact = ArtefactRef.extend({ id: z.uuid() });
export type BoundArtefact = z.infer<typeof BoundArtefact>;

export const ApprovalView = z.object({
	id: z.uuid(),
	kind: z.enum(approvalKinds),
	status: z.string(),
	risk: z.enum(["low", "medium", "high"]),
	requestedAction: z.string(),
	reason: z.string(),
	diffSummary: z.string().nullable(),
	riskNotes: z.array(z.string()),
	runId: z.uuid().nullable(),
	stepRunId: z.uuid().nullable(),
	decisionReason: z.string().nullable(),
	approver: z.string().nullable(),
	requestedAt: z.iso.datetime(),
	decidedAt: z.iso.datetime().nullable(),
	expiresAt: z.iso.datetime().nullable(),
	artefacts: z.array(BoundArtefact),
	// The final message of the step that produced the artefacts, so the card shows the agent's
	// own account next to the files. Untrusted text: render it as text.
	agentMessage: z.string().nullable(),
	// The pull request the worker opened for the run branch, so the diff can be read on GitHub.
	pullRequestUrl: z.url().nullable(),
});
export type ApprovalView = z.infer<typeof ApprovalView>;

export const DecideApprovalResponse = z.discriminatedUnion("result", [
	z.object({ result: z.literal("decided"), approval: ApprovalView }),
	// The artefacts changed since the request: this approval is void and a new one is pending.
	z.object({
		result: z.literal("invalidated"),
		approval: ApprovalView,
		replacement: ApprovalView,
	}),
]);
export type DecideApprovalResponse = z.infer<typeof DecideApprovalResponse>;

/**
 * `contentHash` is `sha256:` followed by the hex SHA-256 of the file's bytes. The API's resolver
 * and the worker both compute it, so an approval is valid only for exactly these bytes.
 */
export const ArtefactContent = ArtefactRef.extend({
	id: z.uuid(),
	// The markdown at `commitSha`, not at the head of the branch.
	content: z.string(),
});
export type ArtefactContent = z.infer<typeof ArtefactContent>;
