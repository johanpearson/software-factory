// Routing happens once, when a job is leased, so the model a step runs on has one owner: the API
// (ADR 0014, #203). The worker runs what the lease says.
import { AgentTaskStep, type Execution } from "@factory/contracts";
import type { EngineContext } from "./context.ts";

/** The profile and model for a leased step, or null for a merge step or a role with no route. */
export function executionFor(ctx: EngineContext, step: unknown): Execution | null {
	const agentStep = AgentTaskStep.safeParse(step);
	if (!agentStep.success || !ctx.router) return null;
	const { role, model } = agentStep.data;
	return ctx.router.route({ role, model }) ?? null;
}
