// Workflow definitions are data, not code (ADR 0009). The engine validates a definition with
// these schemas when it is registered, so a broken graph never reaches a run.
import { z } from "zod";
import { isStepVariable, placeholdersIn } from "./step-variables.ts";

export const STEP_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
export const StepKey = z.string().regex(STEP_KEY_PATTERN, "lower_snake_case step key");

/**
 * Targets that end the run instead of naming a step. `$reject` is for a decision, such as an
 * operator saying no; `$fail` is for something that went wrong.
 */
export const terminalTargets = ["$succeed", "$fail", "$reject"] as const;
export const TransitionTarget = z.union([StepKey, z.enum(terminalTargets)]);

export const Outcome = z.string().regex(STEP_KEY_PATTERN, "lower_snake_case outcome");

/**
 * The first transition whose `when` matches the step's outcome wins; one without `when`
 * matches any outcome. Conditions are declarative on purpose: definitions must be safe to
 * load from data written by agents.
 */
export const Transition = z.strictObject({
	when: z.strictObject({ outcome: Outcome }).optional(),
	to: TransitionTarget,
});
export type Transition = z.infer<typeof Transition>;

export const RetryPolicy = z.strictObject({
	/** Retries after the first attempt. */
	max: z.int().min(0).max(10),
	backoffSeconds: z.int().min(1).max(86_400),
});
export type RetryPolicy = z.infer<typeof RetryPolicy>;

// Agent tasks retry once by default: they are expensive and often fail for semantic reasons
// that a retry will not fix (07 §1).
export const DEFAULT_AGENT_TASK_RETRY: RetryPolicy = { max: 1, backoffSeconds: 60 };
export const DEFAULT_AGENT_TASK_DEADLINE_SECONDS = 3600;

/**
 * A relative glob inside the run's worktree. The worker globs it on disk, so it must not be able
 * to point outside: no absolute paths, no `..`, no Windows separators.
 */
export const ArtefactPathPattern = z
	.string()
	.min(1)
	.refine(
		(p) => !p.startsWith("/") && !p.includes("\\") && !p.split("/").includes(".."),
		"a relative path inside the worktree, with no `..`",
	);

/** An artefact a step must leave in the worktree before it can report success. */
export const ProducedArtefact = z.strictObject({
	/** The artefact type, for example `opportunity_assessment`. Carried through for the engine. */
	type: z.string().regex(STEP_KEY_PATTERN, "lower_snake_case artefact type"),
	path: ArtefactPathPattern,
});
export type ProducedArtefact = z.infer<typeof ProducedArtefact>;

export const AgentTaskStep = z.strictObject({
	type: z.literal("agent_task"),
	role: z.string().min(1),
	instructions: z.string().min(1),
	/** Outcomes the agent may report; transitions may only match these. */
	outcomes: z.array(Outcome).min(1).default(["done"]),
	/** Files the worker must find before it reports `completed`; a missing one fails the attempt. */
	produces: z.array(ProducedArtefact).default([]),
	retry: RetryPolicy.default(DEFAULT_AGENT_TASK_RETRY),
	deadlineSeconds: z
		.int()
		.min(1)
		.max(7 * 86_400)
		.default(DEFAULT_AGENT_TASK_DEADLINE_SECONDS),
	next: z.array(Transition).min(1),
});

// Mirrors approvalKinds in packages/db; a test keeps them in step.
export const approvalKinds = [
	"stage_gate",
	"merge",
	"capability_trust",
	"sensitive_permission",
	"destructive_operation",
	"budget_exceed",
	"infrastructure_change",
	"production_deploy",
] as const;
export const approvalOutcomes = ["approved", "rejected", "changes_requested"] as const;

export const ApprovalStep = z.strictObject({
	type: z.literal("approval"),
	kind: z.enum(approvalKinds),
	risk: z.enum(["low", "medium", "high"]),
	requestedAction: z.string().min(1),
	reason: z.string().min(1),
	/**
	 * The `agent_task` step whose committed artefacts this approval is bound to. The engine
	 * binds what that step's latest successful attempt reported, by exact commit and hash.
	 */
	bind: StepKey.optional(),
	next: z.array(Transition).min(1),
});

export const Step = z.discriminatedUnion("type", [AgentTaskStep, ApprovalStep]);
export type Step = z.infer<typeof Step>;
export type StepType = Step["type"];

export function stepOutcomes(step: Step): readonly string[] {
	return step.type === "approval" ? approvalOutcomes : step.outcomes;
}

export const WorkflowDefinition = z
	.strictObject({
		key: z.string().regex(/^[a-z][a-z0-9_.-]*$/),
		version: z.int().min(1),
		start: StepKey,
		steps: z.record(StepKey, Step),
	})
	.superRefine((def, ctx) => {
		const keys = new Set(Object.keys(def.steps));
		if (!keys.has(def.start)) {
			ctx.addIssue({ code: "custom", path: ["start"], message: `unknown step "${def.start}"` });
		}
		const reachable = new Set<string>();
		const queue = keys.has(def.start) ? [def.start] : [];
		while (queue.length > 0) {
			const key = queue.pop() as string;
			if (reachable.has(key)) continue;
			reachable.add(key);
			for (const t of def.steps[key]?.next ?? []) {
				if (keys.has(t.to)) queue.push(t.to);
			}
		}
		for (const [key, step] of Object.entries(def.steps)) {
			if (step.type === "agent_task") {
				const texts = [step.instructions, ...step.produces.map((p) => p.path)];
				for (const name of texts.flatMap(placeholdersIn).filter((n) => !isStepVariable(n))) {
					ctx.addIssue({
						code: "custom",
						path: ["steps", key],
						message: `unknown step variable {${name}}`,
					});
				}
			}
			if (step.type === "approval" && step.bind !== undefined) {
				const target = def.steps[step.bind];
				if (target?.type !== "agent_task" || target.produces.length === 0) {
					ctx.addIssue({
						code: "custom",
						path: ["steps", key, "bind"],
						message: `"${step.bind}" must be an agent_task step that declares produces`,
					});
				}
			}
			const outcomes = stepOutcomes(step);
			step.next.forEach((t, i) => {
				const path = ["steps", key, "next", i];
				if (!keys.has(t.to) && !(terminalTargets as readonly string[]).includes(t.to)) {
					ctx.addIssue({
						code: "custom",
						path: [...path, "to"],
						message: `unknown step "${t.to}"`,
					});
				}
				if (t.when && !outcomes.includes(t.when.outcome)) {
					ctx.addIssue({
						code: "custom",
						path: [...path, "when", "outcome"],
						message: `step "${key}" never reports outcome "${t.when.outcome}"`,
					});
				}
			});
			// Every outcome needs a route; otherwise a run could stop with nowhere to go.
			for (const outcome of outcomes) {
				if (!step.next.some((t) => !t.when || t.when.outcome === outcome)) {
					ctx.addIssue({
						code: "custom",
						path: ["steps", key, "next"],
						message: `no transition for outcome "${outcome}"`,
					});
				}
			}
			if (!reachable.has(key)) {
				ctx.addIssue({ code: "custom", path: ["steps", key], message: "step is unreachable" });
			}
		}
	});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinition>;
/** A definition as written, before defaults are applied. */
export type WorkflowDefinitionInput = z.input<typeof WorkflowDefinition>;
