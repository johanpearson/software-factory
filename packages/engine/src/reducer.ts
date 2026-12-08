// The engine's decision logic, kept pure so every transition can be unit tested without a
// database. The executor (engine.ts) loads state, calls `decide`, and applies the result in one
// transaction.
import { stepOutcomes, type WorkflowDefinition } from "@factory/contracts";
import type { runStatuses, stepStatuses } from "@factory/db";

export type RunStatus = (typeof runStatuses)[number];
export type StepStatus = (typeof stepStatuses)[number];

export interface CurrentStep {
	id: string;
	stepKey: string;
	attempt: number;
	status: StepStatus;
	/** Failed attempts of this step since the run last entered it, not counting this one. */
	priorFailures: number;
}

export interface RunState {
	status: RunStatus;
	current: CurrentStep | null;
}

export type EngineEvent =
	| { type: "start" }
	| { type: "step_completed"; stepRunId: string; outcome: string; output?: unknown }
	| { type: "step_failed"; stepRunId: string; error: string; retryable: boolean }
	// A usage limit stopped the attempt. Not a failure: the step runs again after the delay.
	| { type: "step_paused"; stepRunId: string; reason: string; delaySeconds: number }
	| { type: "deadline_reached"; stepRunId: string }
	| { type: "cancel_requested"; reason: string }
	| { type: "cancel_acknowledged"; stepRunId: string };

export type Next =
	| { kind: "enter"; stepKey: string; delaySeconds: number; retry: boolean }
	| { kind: "end"; status: "succeeded" | "failed" | "rejected" | "cancelled"; error?: string }
	| { kind: "cancelling" };

export type Decision =
	| { kind: "ignore"; reason: string }
	| {
			kind: "apply";
			closeStep?: {
				status: "succeeded" | "failed" | "cancelled" | "paused";
				output?: unknown;
				error?: string;
			};
			next: Next;
	  };

/** The event is well-formed but not allowed, such as an outcome the step cannot report. */
export class InvalidEventError extends Error {
	override name = "InvalidEventError";
}

const terminalRun: readonly RunStatus[] = ["succeeded", "failed", "rejected", "cancelled"];

/** A run in a terminal status never changes again. The `archived_at` check in the DB repeats this list. */
export const isTerminalRun = (status: string): boolean =>
	(terminalRun as readonly string[]).includes(status);
const activeStep: readonly StepStatus[] = ["pending", "queued", "running", "waiting_approval"];

const ignore = (reason: string): Decision => ({ kind: "ignore", reason });

type Closing = NonNullable<Extract<Decision, { kind: "apply" }>["closeStep"]>;
type AgentTaskStep = Extract<WorkflowDefinition["steps"][string], { type: "agent_task" }>;

/** The live step run an event targets, with its definition. */
interface StepContext {
	run: RunState;
	current: CurrentStep;
	step: WorkflowDefinition["steps"][string];
}

const apply = (next: Next, closeStep?: Closing): Decision =>
	closeStep ? { kind: "apply", closeStep, next } : { kind: "apply", next };

const endRun = (status: "succeeded" | "failed" | "rejected" | "cancelled", error?: string): Next =>
	error === undefined ? { kind: "end", status } : { kind: "end", status, error };

const enter = (stepKey: string, delaySeconds = 0, retry = false): Next => ({
	kind: "enter",
	stepKey,
	delaySeconds,
	retry,
});

/** A step that was cancelling when its attempt ended closes as cancelled, whatever the attempt reported. */
const cancelledInstead = (error?: string): Decision =>
	apply(
		endRun("cancelled"),
		error === undefined ? { status: "cancelled" } : { status: "cancelled", error },
	);

const onStart = (def: WorkflowDefinition, run: RunState): Decision =>
	run.status !== "pending" || run.current ? ignore("run already started") : apply(enter(def.start));

const onCancelRequested = (
	_def: WorkflowDefinition,
	run: RunState,
	event: Extract<EngineEvent, { type: "cancel_requested" }>,
): Decision => {
	if (run.status === "cancelling") return ignore("cancel already requested");
	const { current } = run;
	if (!current || !activeStep.includes(current.status)) {
		return apply(endRun("cancelled", event.reason));
	}
	// Only a step a worker holds needs the worker's cooperation to stop.
	if (current.status === "running") return apply({ kind: "cancelling" });
	return apply(endRun("cancelled", event.reason), { status: "cancelled", error: event.reason });
};

/** `$`-prefixed targets end the run; the two failing ones say which step and outcome did it. */
function endingTransition(target: string, stepKey: string, outcome: string): Next | null {
	const because = `step "${stepKey}" ended the run with outcome "${outcome}"`;
	if (target === "$succeed") return endRun("succeeded");
	if (target === "$fail") return endRun("failed", because);
	if (target === "$reject") return endRun("rejected", because);
	return null;
}

const onStepCompleted = (
	{ run, current, step }: StepContext,
	event: Extract<EngineEvent, { type: "step_completed" }>,
): Decision => {
	if (!stepOutcomes(step).includes(event.outcome)) {
		throw new InvalidEventError(`step "${current.stepKey}" cannot report "${event.outcome}"`);
	}
	const closeStep: Closing = { status: "succeeded", output: event.output };
	if (run.status === "cancelling") return apply(endRun("cancelled"), closeStep);
	const transition = step.next.find((t) => !t.when || t.when.outcome === event.outcome);
	// Registration rejects definitions with an unrouted outcome, so this is a bug.
	if (!transition) throw new Error(`no transition for "${event.outcome}"`);
	const ending = endingTransition(transition.to, current.stepKey, event.outcome);
	return apply(ending ?? enter(transition.to), closeStep);
};

const onCancelAcknowledged = ({ run }: StepContext): Decision =>
	run.status !== "cancelling"
		? ignore("no cancel requested")
		: apply(endRun("cancelled"), { status: "cancelled" });

const onStepPaused = (
	{ run, current, step }: StepContext,
	event: Extract<EngineEvent, { type: "step_paused" }>,
): Decision => {
	if (step.type !== "agent_task") return ignore(`${step.type} steps cannot pause`);
	if (run.status === "cancelling") return cancelledInstead(event.reason);
	// `retry: true` only labels the event; priorFailures ignores paused attempts, so
	// pausing never uses up the step's retries.
	return apply(enter(current.stepKey, event.delaySeconds, true), {
		status: "paused",
		error: event.reason,
	});
};

/** Retry with exponential backoff while attempts remain, otherwise fail the run. */
function failOrRetry(current: CurrentStep, step: AgentTaskStep, error: string, retryable: boolean) {
	const closeStep: Closing = { status: "failed", error };
	if (retryable && current.priorFailures < step.retry.max) {
		const delaySeconds = step.retry.backoffSeconds * 2 ** current.priorFailures;
		return apply(enter(current.stepKey, delaySeconds, true), closeStep);
	}
	const attempts = current.priorFailures + 1;
	const message = `step "${current.stepKey}" failed after ${attempts} attempt(s): ${error}`;
	return apply(endRun("failed", message), closeStep);
}

const onStepFailed = (
	{ run, current, step }: StepContext,
	event: Extract<EngineEvent, { type: "step_failed" }>,
): Decision => {
	if (step.type !== "agent_task") return ignore(`${step.type} steps cannot fail`);
	if (run.status === "cancelling") return cancelledInstead(event.error);
	return failOrRetry(current, step, event.error, event.retryable);
};

const onDeadlineReached = ({ run, current, step }: StepContext): Decision => {
	if (step.type !== "agent_task") return ignore(`${step.type} steps cannot fail`);
	const error = `deadline of ${step.deadlineSeconds}s exceeded`;
	if (run.status === "cancelling") return cancelledInstead(error);
	return failOrRetry(current, step, error, true);
};

/** The live step run an event targets, or the reason it targets none. */
function liveStepContext(
	def: WorkflowDefinition,
	run: RunState,
	stepRunId: string,
): StepContext | string {
	const { current } = run;
	if (!current || current.id !== stepRunId) return "not the current step run";
	if (!activeStep.includes(current.status)) return `step run is ${current.status}`;
	const step = def.steps[current.stepKey];
	if (!step) throw new Error(`step "${current.stepKey}" missing from its pinned definition`);
	return { run, current, step };
}

/**
 * Events about one step run. Anything that does not target the live step is a duplicate or late
 * delivery and must change nothing.
 */
const forLiveStep =
	<E extends Extract<EngineEvent, { stepRunId: string }>>(
		handler: (ctx: StepContext, event: E) => Decision,
	) =>
	(def: WorkflowDefinition, run: RunState, event: E): Decision => {
		const live = liveStepContext(def, run, event.stepRunId);
		return typeof live === "string" ? ignore(live) : handler(live, event);
	};

type Handlers = {
	[K in EngineEvent["type"]]: (
		def: WorkflowDefinition,
		run: RunState,
		event: Extract<EngineEvent, { type: K }>,
	) => Decision;
};

const handlers: Handlers = {
	start: onStart,
	cancel_requested: onCancelRequested,
	step_completed: forLiveStep(onStepCompleted),
	cancel_acknowledged: forLiveStep(onCancelAcknowledged),
	step_paused: forLiveStep(onStepPaused),
	step_failed: forLiveStep(onStepFailed),
	deadline_reached: forLiveStep(onDeadlineReached),
};

export function decide(def: WorkflowDefinition, run: RunState, event: EngineEvent): Decision {
	if (isTerminalRun(run.status)) return ignore(`run is ${run.status}`);
	const handle = handlers[event.type] as (
		def: WorkflowDefinition,
		run: RunState,
		event: EngineEvent,
	) => Decision;
	return handle(def, run, event);
}
