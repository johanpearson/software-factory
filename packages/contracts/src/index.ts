import { z } from "zod";

export const HealthResponse = z.object({
	status: z.literal("ok"),
	service: z.enum(["api"]),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export * from "./workflow.ts";
