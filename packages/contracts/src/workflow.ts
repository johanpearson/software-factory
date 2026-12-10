// Workflow definitions are data, not code (ADR 0009). The engine validates a definition with
// these schemas when it is registered, so a broken graph never reaches a run.
import { z } from "zod";
import { parallelIssues } from "./parallel-issues.ts";
import { isStepVariable, placeholdersIn } from "./step-variables.ts";

export const STEP_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
export const StepKey = z.string().regex(STEP_KEY_PATTERN, "lower_snake_case step key");

/**
 * Targets that end the run instead of naming a step. `$reject` is for a decision, such as an
 * operator saying no; `$fail` is for something that went wrong.
 */
export const terminalTargets = ["$succeed", "$fail", "$reject"] as const;
/** Ends a branch of a `parallel` step; the parallel step then decides what happens next. */
export const JOIN_TARGET = "$join";
export const TransitionTarget = z.union([StepKey, z.enum(terminalTargets), z.literal(JOIN_TARGET)]);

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
	/**
	 * Overrides the role's model for this step. The API checks it against `ai/models.yaml` when it
	 * loads the workflow file.
	 */
	model: z.string().min(1).optional(),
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
	 * The `agent_task` step, or list of steps, whose committed artefacts this approval is bound to.
	 * The engine binds what each step's latest successful attempt reported, by exact commit and
	 * hash. In a list, the last step is the one that committed last, so its commit is the tip of
	 * the run branch that the merge step merges.
	 */
	bind: z.union([StepKey, z.array(StepKey).min(1)]).optional(),
	next: z.array(Transition).min(1),
});

/**
 * Squash-merges the run's pull request once an approval has passed. The worker holds the write
 * token, so it runs the merge as a job. It merges only if the pull request still ends at the
 * commit the approval is bound to, so content nobody approved never reaches the default branch.
 */
export const MergeStep = z.strictObject({
	type: z.literal("merge"),
	/** The approval step whose binding is merged. It must declare `bind`. */
	approval: StepKey,
	retry: RetryPolicy.default(DEFAULT_AGENT_TASK_RETRY),
	deadlineSeconds: z
		.int()
		.min(1)
		.max(7 * 86_400)
		.default(900),
	next: z.array(Transition).min(1),
});

export const mergeOutcomes = ["merged"] as const;

/** The steps an approval binds, in the order the definition names them; empty when it binds none. */
export function bindTargets(step: { bind?: string | string[] | undefined }): string[] {
	if (step.bind === undefined) return [];
	return typeof step.bind === "string" ? [step.bind] : step.bind;
}

/**
 * Runs several `agent_task` steps as one unit and continues when every branch has succeeded. The
 * step owns the join, so one place knows which branches are done. Branches share the run's
 * worktree, so the API leases them one at a time, in the order listed.
 */
export const ParallelStep = z.strictObject({
	type: z.literal("parallel"),
	branches: z.array(StepKey).min(2),
	next: z.array(Transition).min(1),
});

export type ParallelStep = z.infer<typeof ParallelStep>;

export const parallelOutcomes = ["joined"] as const;

export const Step = z.discriminatedUnion("type", [
	AgentTaskStep,
	ApprovalStep,
	MergeStep,
	ParallelStep,
]);
export type Step = z.infer<typeof Step>;
export type StepType = Step["type"];

export function stepOutcomes(step: Step): readonly string[] {
	switch (step.type) {
		case "approval":
			return approvalOutcomes;
		case "merge":
			return mergeOutcomes;
		case "parallel":
			return parallelOutcomes;
		case "agent_task":
			return step.outcomes;
	}
}

type Path = (string | number)[];

/** One thing wrong with a definition, and where. */
export interface Issue {
	path: Path;
	message: string;
}

/** What each check may look at: the definition's steps, by key. */
export type Steps = Record<string, Step>;

const hasStep = (steps: Steps, key: string): boolean => Object.hasOwn(steps, key);

const isTerminal = (target: string): boolean =>
	(terminalTargets as readonly string[]).includes(target) || target === JOIN_TARGET;

/** Where a run can go from a step: its transitions, and for a parallel step its branches. */
function successorsOf(step: Step | undefined): string[] {
	const branches = step?.type === "parallel" ? step.branches : [];
	return [...branches, ...(step?.next ?? []).map((t) => t.to)];
}

/** Steps a run can reach from `start`, following every transition. */
function reachableFrom(start: string, steps: Steps): Set<string> {
	const reachable = new Set<string>();
	const queue = hasStep(steps, start) ? [start] : [];
	for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
		if (reachable.has(key)) continue;
		reachable.add(key);
		for (const to of successorsOf(steps[key])) if (hasStep(steps, to)) queue.push(to);
	}
	return reachable;
}

function startIssues(def: { start: string; steps: Steps }): Issue[] {
	if (hasStep(def.steps, def.start)) return [];
	return [{ path: ["start"], message: `unknown step "${def.start}"` }];
}

/** Placeholders in an agent task's text that are not step variables. */
function variableIssues(key: string, step: Step): Issue[] {
	if (step.type !== "agent_task") return [];
	const texts = [step.instructions, ...step.produces.map((p) => p.path)];
	return texts
		.flatMap(placeholdersIn)
		.filter((name) => !isStepVariable(name))
		.map((name) => ({ path: ["steps", key], message: `unknown step variable {${name}}` }));
}

/** A step that points at another step, and what that step must be. */
interface Reference {
	field: string;
	target: string;
	needs: string;
	accepts: (step: Step | undefined) => boolean;
}

function referencesOf(step: Step): Reference[] {
	if (step.type === "approval") {
		// An approval can only bind to agent tasks that declare what they produce.
		return bindTargets(step).map((target) => ({
			field: "bind",
			target,
			needs: "an agent_task step that declares produces",
			accepts: (t) => t?.type === "agent_task" && t.produces.length > 0,
		}));
	}
	if (step.type === "merge") {
		return [
			{
				field: "approval",
				target: step.approval,
				needs: "an approval step that declares bind",
				accepts: (t) => t?.type === "approval" && t.bind !== undefined,
			},
		];
	}
	return [];
}

function referenceIssues(key: string, step: Step, steps: Steps): Issue[] {
	return referencesOf(step)
		.filter((ref) => !ref.accepts(steps[ref.target]))
		.map((ref) => ({
			path: ["steps", key, ref.field],
			message: `"${ref.target}" must be ${ref.needs}`,
		}));
}

/** Each transition must lead somewhere that exists and match an outcome the step can report. */
function transitionIssues(key: string, step: Step, steps: Steps): Issue[] {
	const outcomes = stepOutcomes(step);
	return step.next.flatMap((t, i): Issue[] => {
		const path = ["steps", key, "next", i];
		const unknownTarget = !hasStep(steps, t.to) && !isTerminal(t.to);
		const unknownOutcome = t.when !== undefined && !outcomes.includes(t.when.outcome);
		return [
			...(unknownTarget ? [{ path: [...path, "to"], message: `unknown step "${t.to}"` }] : []),
			...(unknownOutcome
				? [
						{
							path: [...path, "when", "outcome"],
							message: `step "${key}" never reports outcome "${t.when?.outcome}"`,
						},
					]
				: []),
		];
	});
}

/** Every outcome needs a route; otherwise a run could stop with nowhere to go. */
function routingIssues(key: string, step: Step): Issue[] {
	return stepOutcomes(step)
		.filter((outcome) => !step.next.some((t) => !t.when || t.when.outcome === outcome))
		.map((outcome) => ({
			path: ["steps", key, "next"],
			message: `no transition for outcome "${outcome}"`,
		}));
}

/** The graph a step sits in: all steps by key, and which of them a run can reach. */
interface Graph {
	steps: Steps;
	reachable: Set<string>;
}

function stepIssues(key: string, { steps, reachable }: Graph): Issue[] {
	const step = steps[key] as Step;
	return [
		...variableIssues(key, step),
		...referenceIssues(key, step, steps),
		...transitionIssues(key, step, steps),
		...routingIssues(key, step),
		...(reachable.has(key) ? [] : [{ path: ["steps", key], message: "step is unreachable" }]),
	];
}

function definitionIssues(def: { start: string; steps: Steps }): Issue[] {
	const reachable = reachableFrom(def.start, def.steps);
	return [
		...startIssues(def),
		...Object.keys(def.steps).flatMap((key) => stepIssues(key, { steps: def.steps, reachable })),
		...parallelIssues(def),
	];
}

export const WorkflowDefinition = z
	.strictObject({
		key: z.string().regex(/^[a-z][a-z0-9_.-]*$/),
		version: z.int().min(1),
		start: StepKey,
		steps: z.record(StepKey, Step),
	})
	.superRefine((def, ctx) => {
		for (const { path, message } of definitionIssues(def)) {
			ctx.addIssue({ code: "custom", path, message });
		}
	});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinition>;
/** A definition as written, before defaults are applied. */
export type WorkflowDefinitionInput = z.input<typeof WorkflowDefinition>;
