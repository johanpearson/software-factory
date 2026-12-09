// A workflow definition is data that is written once and run for many ideas, so a step cannot
// hold an idea's or product's id. Steps may name it as `{ideaId}` or `{productId}`; the worker fills it in from the run context
// just before the job starts. Everything downstream (the prompt, the file check, the commit and
// the pre-approved write rule) reads the expanded step, so the path has one owner.
import type { z } from "zod";
import type { AgentTaskStep } from "./workflow.ts";

export const STEP_VARIABLES = ["ideaId", "productId"] as const;
export type StepVariable = (typeof STEP_VARIABLES)[number];

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g;
// The id becomes part of a glob and of a permission rule, so only a plain UUID may take its place.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class StepVariableError extends Error {
	override name = "StepVariableError";
}

export function placeholdersIn(text: string): string[] {
	return [...text.matchAll(PLACEHOLDER)].map((m) => m[1] as string);
}

export function isStepVariable(name: string): name is StepVariable {
	return (STEP_VARIABLES as readonly string[]).includes(name);
}

type Step = z.infer<typeof AgentTaskStep>;

function resolveVariable(name: string, context: Record<string, unknown>): string {
	if (!isStepVariable(name)) throw new StepVariableError(`unknown step variable {${name}}`);
	const value = context[name];
	if (typeof value !== "string" || !UUID.test(value)) {
		throw new StepVariableError(`the run context has no valid ${name} for {${name}}`);
	}
	return value;
}

/** Returns the step with its variables filled in. Throws `StepVariableError` if one cannot be. */
export function expandStep(step: Step, context: Record<string, unknown>): Step {
	const fill = (text: Step["instructions"]) =>
		text.replace(PLACEHOLDER, (...match) => resolveVariable(match[1] as string, context));
	return {
		...step,
		instructions: fill(step.instructions),
		produces: step.produces.map((p) => ({ ...p, path: fill(p.path) })),
	};
}
