// Products: an accepted idea that has been promoted (issue #124).
import { z } from "zod";

export const ProductStatus = z.enum(["draft", "defining", "defined"]);
export type ProductStatus = z.infer<typeof ProductStatus>;

export const PromoteIdeaRequest = z.strictObject({
	name: z.string().trim().min(1).max(200),
});
export type PromoteIdeaRequest = z.infer<typeof PromoteIdeaRequest>;

export const ProductView = z.object({
	id: z.uuid(),
	ideaId: z.uuid(),
	name: z.string(),
	status: ProductStatus,
	repo: z.string(),
	docsPath: z.string(),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime(),
});
export type ProductView = z.infer<typeof ProductView>;
