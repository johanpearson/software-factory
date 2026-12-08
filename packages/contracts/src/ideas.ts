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

/** Only the text the operator wrote. At least one field, so an empty edit is a 400, not a no-op. */
export const UpdateIdeaRequest = z
	.strictObject({
		title: CreateIdeaRequest.shape.title,
		description: CreateIdeaRequest.shape.description.unwrap(),
		tags: CreateIdeaRequest.shape.tags.unwrap(),
	})
	.partial()
	.refine((v) => Object.keys(v).length > 0, "give at least one of title, description or tags");
export type UpdateIdeaRequest = z.infer<typeof UpdateIdeaRequest>;

export const ListIdeasQuery = z.strictObject({
	status: IdeaStatus.optional(),
	// Archived ideas are tidied away, so they stay hidden unless asked for.
	archived: z.enum(["hide", "show"]).default("hide"),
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
	archivedAt: z.iso.datetime().nullable(),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime(),
});
export type IdeaView = z.infer<typeof IdeaView>;

export const StartAssessmentResponse = z.object({ runId: z.uuid() });
export type StartAssessmentResponse = z.infer<typeof StartAssessmentResponse>;

/** `applied: false` means there was nothing to do, such as an idea that is already archived. */
export const ArchiveIdeaResponse = z.union([
	z.object({ applied: z.literal(true) }),
	z.object({ applied: z.literal(false), reason: z.string() }),
]);
export type ArchiveIdeaResponse = z.infer<typeof ArchiveIdeaResponse>;
