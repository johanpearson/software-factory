// The engine's decision logic, kept pure so every transition can be unit tested without a
// database. The executor (engine.ts) loads state, calls `decide`, and applies the result in one
// transaction.
import {
	type ParallelStep,
	type Step,
	stepOutcomes,
	type WorkflowDefinition,
} from "@factory/contracts";
import { decideCancelOnParallel, decideForBranch } from "./branch-reducer.ts";
import { decisions } from "./decisions.ts";
import {
	type Closing,
	type CurrentStep,
	type Decision,
	type EngineEvent,
	InvalidEventError,
	type RunState,
	type RunStatus,
} from "./reducer-types.ts";

export * from "./reducer-types.ts";

const { activeStep, apply, endingTransition, endRun, enter, ignore } = decisions;

const terminalRun: readonly RunStatus[] = ["succeeded", "failed", "rejected", "cancelled"];

/** A run in a terminal status never changes again. The `archived_at` check in the DB repeats this list. */
export const isTerminalRun = (status: string): boolean =>
	(terminalRun as readonly string[]).includes(status);
type WorkerStep = Extract<Step, { type: "agent_task" | "merge" }>;

/** The live step run an event targets, with its definition. */
interface StepContext {
	run: RunState;
	current: CurrentStep;
	step: Exclude<Step, ParallelStep>;
}

/** A step that was cancelling when its attempt ended closes as cancelled, whatever the attempt reported. */
const cancelledInstead = (error?: string): Decision =>
	apply(
		endRun("cancelled"),
		error === undefined ? { status: "cancelled" } : { status: "cancelled", error },
	);

const onStart = (def: WorkflowDefinition, run: RunState): Decision =>
	run.status !== "pending" || run.current
		? ignore("run already started")
		: apply(enter({ stepKey: def.start }));

/** The parallel step the run is on, with its branch state, or null when it is on another step. */
function parallelVisit(def: WorkflowDefinition, run: RunState) {
	const owner = run.current;
	const parallel = owner && def.steps[owner.stepKey];
	return owner && parallel?.type === "parallel" ? { run, owner, parallel } : null;
}

const onCancelRequested = (
	def: WorkflowDefinition,
	run: RunState,
	event: Extract<EngineEvent, { type: "cancel_requested" }>,
): Decision => {
	if (run.status === "cancelling") return ignore("cancel already requested");
	const visit = parallelVisit(def, run);
	if (visit) return decideCancelOnParallel(visit, event.reason);
	const { current } = run;
	if (!current || !activeStep.includes(current.status)) {
		return apply(endRun("cancelled", event.reason));
	}
	// Only a step a worker holds needs the worker's cooperation to stop.
	if (current.status === "running") return apply({ kind: "cancelling" });
	return apply(endRun("cancelled", event.reason), { status: "cancelled", error: event.reason });
};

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
	const ending = endingTransition({
		target: transition.to,
		stepKey: current.stepKey,
		outcome: event.outcome,
	});
	return apply(ending ?? enter({ stepKey: transition.to }), closeStep);
};

const onCancelAcknowledged = ({ run }: StepContext): Decision =>
	run.status !== "cancelling"
		? ignore("no cancel requested")
		: apply(endRun("cancelled"), { status: "cancelled" });

const onStepPaused = (
	{ run, current, step }: StepContext,
	event: Extract<EngineEvent, { type: "step_paused" }>,
): Decision => {
	if (step.type === "approval") return ignore("approval steps cannot pause");
	if (run.status === "cancelling") return cancelledInstead(event.reason);
	// `retry: true` only labels the event; priorFailures ignores paused attempts, so
	// pausing never uses up the step's retries.
	return apply(enter({ stepKey: current.stepKey, delaySeconds: event.delaySeconds, retry: true }), {
		status: "paused",
		error: event.reason,
	});
};

/** Retry with exponential backoff while attempts remain, otherwise fail the run. */
function failOrRetry(current: CurrentStep, step: WorkerStep, error: string, retryable: boolean) {
	const closeStep: Closing = { status: "failed", error };
	if (retryable && current.priorFailures < step.retry.max) {
		const delaySeconds = step.retry.backoffSeconds * 2 ** current.priorFailures;
		return apply(enter({ stepKey: current.stepKey, delaySeconds, retry: true }), closeStep);
	}
	const attempts = current.priorFailures + 1;
	const message = `step "${current.stepKey}" failed after ${attempts} attempt(s): ${error}`;
	return apply(endRun("failed", message), closeStep);
}

const onStepFailed = (
	{ run, current, step }: StepContext,
	event: Extract<EngineEvent, { type: "step_failed" }>,
): Decision => {
	if (step.type === "approval") return ignore("approval steps cannot fail");
	if (run.status === "cancelling") return cancelledInstead(event.error);
	return failOrRetry(current, step, event.error, event.retryable);
};

const onDeadlineReached = ({ run, current, step }: StepContext): Decision => {
	if (step.type === "approval") return ignore("approval steps cannot fail");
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
	// A parallel step has no attempt of its own to report on; its branches do.
	if (step.type === "parallel") return "parallel steps take no step events";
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

/** The decision for an event about a branch of the current parallel step, or null if it is not one. */
function decideBranchEvent(def: WorkflowDefinition, run: RunState, event: EngineEvent) {
	if (!("stepRunId" in event)) return null;
	const visit = parallelVisit(def, run);
	const branch = run.branches.find((b) => b.id === event.stepRunId);
	if (!visit || !branch) return null;
	const step = def.steps[branch.stepKey];
	if (step?.type !== "agent_task")
		throw new Error(`branch "${branch.stepKey}" is not an agent_task`);
	return decideForBranch(visit, branch, step, event);
}

export function decide(def: WorkflowDefinition, run: RunState, event: EngineEvent): Decision {
	if (isTerminalRun(run.status)) return ignore(`run is ${run.status}`);
	const branchDecision = decideBranchEvent(def, run, event);
	if (branchDecision) return branchDecision;
	const handle = handlers[event.type] as (
		def: WorkflowDefinition,
		run: RunState,
		event: EngineEvent,
	) => Decision;
	return handle(def, run, event);
}
