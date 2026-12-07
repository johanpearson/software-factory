// Ideas: captured by the operator, assessed by the Stage 1 workflow (issue #16).
import { z } from "zod";

export const IdeaStatus = z.enum(["captured", "assessing", "accepted", "rejected"]);
export type IdeaStatus = z.infer<typeof IdeaStatus>;

const Tag = z.string().trim().min(1).max(40);

export const CreateIdeaRequest = z.strictObject({
	title: z.string().trim().min(1).max(200),
	description: z.string().max(20_000).default(""),
	tags: z.array(Tag).max(20).default([]),
	source: z.string().trim().min(1).max(50).default("manual"),
});
export type CreateIdeaRequest = z.infer<typeof CreateIdeaRequest>;

export const ListIdeasQuery = z.strictObject({
	status: IdeaStatus.optional(),
	limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListIdeasQuery = z.infer<typeof ListIdeasQuery>;

export const IdeaView = z.object({
	id: z.uuid(),
	title: z.string(),
	description: z.string(),
	status: IdeaStatus,
	tags: z.array(z.string()),
	source: z.string(),
	// Copied from the approved assessment; null until one is approved.
	verdict: z.string().nullable(),
	score: z.int().min(0).max(100).nullable(),
	assessmentRunId: z.uuid().nullable(),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime(),
});
export type IdeaView = z.infer<typeof IdeaView>;

export const StartAssessmentResponse = z.object({ runId: z.uuid() });
export type StartAssessmentResponse = z.infer<typeof StartAssessmentResponse>;
