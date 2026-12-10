// Products: an accepted idea that has been promoted (issue #124).
import { z } from "zod";
import { BoundArtefact } from "./approvals.ts";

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
	// The product.define run; null until the operator starts it.
	defineRunId: z.uuid().nullable(),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime(),
});
export type ProductView = z.infer<typeof ProductView>;

/** A document the operator approved for the product, at the commit they approved. */
export const ProductDocument = BoundArtefact.extend({ title: z.string().nullable() });
export type ProductDocument = z.infer<typeof ProductDocument>;

export const ProductDocumentsResponse = z.object({ documents: z.array(ProductDocument) });
export type ProductDocumentsResponse = z.infer<typeof ProductDocumentsResponse>;

export const DefineProductResponse = z.object({ runId: z.uuid() });
export type DefineProductResponse = z.infer<typeof DefineProductResponse>;
