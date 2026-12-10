// Workflow definitions as the Workflows page lists them, and retiring one (issue #133).
import { z } from "zod";

/**
 * Why a definition cannot be retired. A run pins its definition, so a used one stays. The newest
 * active version of a workflow the factory starts itself (an assessment, a product definition)
 * stays too, so those buttons keep working.
 */
export const RetireBlocker = z.enum(["used_by_runs", "newest_of_factory_workflow"]);
export type RetireBlocker = z.infer<typeof RetireBlocker>;

export const DefinitionSummary = z.object({
	id: z.uuid(),
	key: z.string(),
	version: z.int(),
	createdAt: z.iso.datetime(),
	retiredAt: z.iso.datetime().nullable(),
	runCount: z.int(),
	/** Null when it can be retired, and for one already retired. */
	retireBlocker: RetireBlocker.nullable(),
});
export type DefinitionSummary = z.infer<typeof DefinitionSummary>;

export const DefinitionList = z.object({ definitions: z.array(DefinitionSummary) });
export type DefinitionList = z.infer<typeof DefinitionList>;
