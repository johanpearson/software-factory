import { z } from "zod";

export const HealthResponse = z.object({
	status: z.literal("ok"),
	service: z.enum(["api"]),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export * from "./approvals.ts";
export * from "./assessment.ts";
export * from "./auth.ts";
export * from "./definitions.ts";
export * from "./front-matter.ts";
export * from "./ideas.ts";
export { branchOwners } from "./parallel-issues.ts";
export * from "./products.ts";
export * from "./quiet-hours.ts";
export * from "./runs.ts";
export * from "./settings.ts";
export * from "./step-variables.ts";
export * from "./story.ts";
export * from "./usage.ts";
export * from "./worker.ts";
export * from "./workflow.ts";
