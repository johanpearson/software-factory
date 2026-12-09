// The rules for a `parallel` step. The step owns the join: it continues when every branch has
// succeeded, fails when one branch runs out of retries, and cancels with the run. Branches share
// the run's worktree, so only one runs at a time; the next starts when the previous succeeds.
import type { ParallelStep, Step } from "@factory/contracts";
import { decisions } from "./decisions.ts";
import {
	type Closing,
	type CurrentStep,
	type Decision,
	type EngineEvent,
	InvalidEventError,
	type RunState,
	type StepClosing,
} from "./reducer-types.ts";

const { apply, endingTransition, endRun, enter, enterBranch, ignore, isActive } = decisions;

type AgentTaskStep = Extract<Step, { type: "agent_task" }>;

/** The parallel step the run is on, its step run, and every branch started so far. */
export interface ParallelVisit {
	run: RunState;
	owner: CurrentStep;
	parallel: ParallelStep;
}

interface BranchContext extends ParallelVisit {
	branch: CurrentStep;
	step: AgentTaskStep;
}

type WindDown = "succeeded" | "failed" | "cancelled";

/** Closes the branch that ended, every other branch still active, and the parallel step itself. */
function windDown(
	{ run, owner, branch }: Pick<BranchContext, "run" | "owner"> & { branch?: CurrentStep },
	ending: { branch?: Closing; owner: WindDown; error?: string },
): StepClosing[] {
	const others = run.branches.filter((b) => b.id !== branch?.id && isActive(b));
	const cancel: Closing = { status: "cancelled", ...(ending.error ? { error: ending.error } : {}) };
	return [
		...(branch && ending.branch ? [{ step: branch, ...ending.branch }] : []),
		...others.map((step) => ({ step, ...cancel })),
		{ step: owner, status: ending.owner, ...(ending.error ? { error: ending.error } : {}) },
	];
}

/** The branch to start after `done` succeeds, or null when every branch has. */
function nextBranch({ run, parallel }: ParallelVisit, done: CurrentStep): string | null {
	const succeeded = (key: string) =>
		key === done.stepKey || run.branches.some((b) => b.stepKey === key && b.status === "succeeded");
	return parallel.branches.find((key) => !succeeded(key)) ?? null;
}

const onCompleted = (
	ctx: BranchContext,
	event: Extract<EngineEvent, { type: "step_completed" }>,
): Decision => {
	const { branch, step, run, owner, parallel } = ctx;
	if (!step.outcomes.includes(event.outcome)) {
		throw new InvalidEventError(`step "${branch.stepKey}" cannot report "${event.outcome}"`);
	}
	const done: Closing = { status: "succeeded", output: event.output };
	if (run.status === "cancelling") {
		return apply(
			endRun("cancelled"),
			undefined,
			windDown(ctx, { branch: done, owner: "cancelled" }),
		);
	}
	const waiting = nextBranch(ctx, branch);
	if (waiting !== null)
		return apply(enterBranch({ stepKey: waiting }), undefined, [{ step: branch, ...done }]);
	const transition = parallel.next.find((t) => !t.when || t.when.outcome === "joined");
	// Registration rejects a parallel step with an unrouted outcome, so this is a bug.
	if (!transition) throw new Error(`no transition for "joined" on "${owner.stepKey}"`);
	const ending = endingTransition({
		target: transition.to,
		stepKey: owner.stepKey,
		outcome: "joined",
	});
	return apply(
		ending ?? enter({ stepKey: transition.to }),
		undefined,
		windDown({ run, owner, branch }, { branch: done, owner: "succeeded" }),
	);
};

/** A cancelling run closes whatever the attempt reported as cancelled. */
const cancelledInstead = (ctx: BranchContext, error?: string): Decision =>
	apply(
		endRun("cancelled"),
		undefined,
		windDown(ctx, {
			branch: { status: "cancelled", ...(error ? { error } : {}) },
			owner: "cancelled",
		}),
	);

/** Retry the branch with exponential backoff while attempts remain, otherwise fail the run. */
function failOrRetry(ctx: BranchContext, error: string, retryable: boolean): Decision {
	const { branch, step } = ctx;
	const failed: Closing = { status: "failed", error };
	if (retryable && branch.priorFailures < step.retry.max) {
		const delay = step.retry.backoffSeconds * 2 ** branch.priorFailures;
		return apply(
			enterBranch({ stepKey: branch.stepKey, delaySeconds: delay, retry: true }),
			undefined,
			[{ step: branch, ...failed }],
		);
	}
	const attempts = branch.priorFailures + 1;
	const message = `step "${branch.stepKey}" failed after ${attempts} attempt(s): ${error}`;
	return apply(
		endRun("failed", message),
		undefined,
		windDown(ctx, { branch: failed, owner: "failed", error: message }),
	);
}

const handlers = {
	step_completed: onCompleted,
	step_failed: (ctx: BranchContext, e: Extract<EngineEvent, { type: "step_failed" }>) =>
		ctx.run.status === "cancelling"
			? cancelledInstead(ctx, e.error)
			: failOrRetry(ctx, e.error, e.retryable),
	deadline_reached: (ctx: BranchContext) => {
		const error = `deadline of ${ctx.step.deadlineSeconds}s exceeded`;
		return ctx.run.status === "cancelling"
			? cancelledInstead(ctx, error)
			: failOrRetry(ctx, error, true);
	},
	step_paused: (ctx: BranchContext, e: Extract<EngineEvent, { type: "step_paused" }>) =>
		ctx.run.status === "cancelling"
			? cancelledInstead(ctx, e.reason)
			: apply(
					enterBranch({ stepKey: ctx.branch.stepKey, delaySeconds: e.delaySeconds, retry: true }),
					undefined,
					[{ step: ctx.branch, status: "paused", error: e.reason }],
				),
	cancel_acknowledged: (ctx: BranchContext) =>
		ctx.run.status !== "cancelling" ? ignore("no cancel requested") : cancelledInstead(ctx),
};

/** An event about one branch's step run. Late or duplicate deliveries change nothing. */
export function decideForBranch(
	visit: ParallelVisit,
	branch: CurrentStep,
	step: AgentTaskStep,
	event: Extract<EngineEvent, { stepRunId: string }>,
): Decision {
	if (!isActive(branch)) return ignore(`step run is ${branch.status}`);
	const ctx: BranchContext = { ...visit, branch, step };
	const handle = handlers[event.type] as (c: BranchContext, e: typeof event) => Decision;
	return handle(ctx, event);
}

/**
 * A cancel while the run is on a parallel step. A branch a worker holds must stop cooperatively;
 * otherwise nothing is running and everything closes at once.
 */
export function decideCancelOnParallel(visit: ParallelVisit, reason: string): Decision {
	if (visit.run.status === "cancelling") return ignore("cancel already requested");
	if (visit.run.branches.some((b) => b.status === "running")) return apply({ kind: "cancelling" });
	return apply(
		endRun("cancelled", reason),
		undefined,
		windDown(visit, { owner: "cancelled", error: reason }),
	);
}
