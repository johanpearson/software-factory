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

export function decide(def: WorkflowDefinition, run: RunState, event: EngineEvent): Decision {
	if (terminalRun.includes(run.status)) return ignore(`run is ${run.status}`);

	if (event.type === "start") {
		if (run.status !== "pending" || run.current) return ignore("run already started");
		return {
			kind: "apply",
			next: { kind: "enter", stepKey: def.start, delaySeconds: 0, retry: false },
		};
	}

	if (event.type === "cancel_requested") {
		if (run.status === "cancelling") return ignore("cancel already requested");
		const { current } = run;
		if (!current || !activeStep.includes(current.status)) {
			return { kind: "apply", next: { kind: "end", status: "cancelled", error: event.reason } };
		}
		// Only a step a worker holds needs the worker's cooperation to stop.
		if (current.status === "running") return { kind: "apply", next: { kind: "cancelling" } };
		return {
			kind: "apply",
			closeStep: { status: "cancelled", error: event.reason },
			next: { kind: "end", status: "cancelled", error: event.reason },
		};
	}

	// The rest are about one step run. Anything that does not target the live step is a
	// duplicate or late delivery and must change nothing.
	const { current } = run;
	if (!current || current.id !== event.stepRunId) return ignore("not the current step run");
	if (!activeStep.includes(current.status)) return ignore(`step run is ${current.status}`);
	const step = def.steps[current.stepKey];
	if (!step) throw new Error(`step "${current.stepKey}" missing from its pinned definition`);

	switch (event.type) {
		case "step_completed": {
			if (!stepOutcomes(step).includes(event.outcome)) {
				throw new InvalidEventError(`step "${current.stepKey}" cannot report "${event.outcome}"`);
			}
			const closeStep = { status: "succeeded" as const, output: event.output };
			if (run.status === "cancelling") {
				return { kind: "apply", closeStep, next: { kind: "end", status: "cancelled" } };
			}
			const transition = step.next.find((t) => !t.when || t.when.outcome === event.outcome);
			// Registration rejects definitions with an unrouted outcome, so this is a bug.
			if (!transition) throw new Error(`no transition for "${event.outcome}"`);
			if (transition.to === "$succeed") {
				return { kind: "apply", closeStep, next: { kind: "end", status: "succeeded" } };
			}
			if (transition.to === "$fail") {
				const error = `step "${current.stepKey}" ended the run with outcome "${event.outcome}"`;
				return { kind: "apply", closeStep, next: { kind: "end", status: "failed", error } };
			}
			if (transition.to === "$reject") {
				const error = `step "${current.stepKey}" ended the run with outcome "${event.outcome}"`;
				return { kind: "apply", closeStep, next: { kind: "end", status: "rejected", error } };
			}
			return {
				kind: "apply",
				closeStep,
				next: { kind: "enter", stepKey: transition.to, delaySeconds: 0, retry: false },
			};
		}

		case "cancel_acknowledged":
			if (run.status !== "cancelling") return ignore("no cancel requested");
			return {
				kind: "apply",
				closeStep: { status: "cancelled" },
				next: { kind: "end", status: "cancelled" },
			};

		case "step_paused": {
			if (step.type !== "agent_task") return ignore(`${step.type} steps cannot pause`);
			if (run.status === "cancelling") {
				return {
					kind: "apply",
					closeStep: { status: "cancelled", error: event.reason },
					next: { kind: "end", status: "cancelled" },
				};
			}
			return {
				kind: "apply",
				closeStep: { status: "paused", error: event.reason },
				// `retry: true` only labels the event; priorFailures ignores paused attempts, so
				// pausing never uses up the step's retries.
				next: {
					kind: "enter",
					stepKey: current.stepKey,
					delaySeconds: event.delaySeconds,
					retry: true,
				},
			};
		}

		case "step_failed":
		case "deadline_reached": {
			if (step.type !== "agent_task") return ignore(`${step.type} steps cannot fail`);
			const error =
				event.type === "deadline_reached"
					? `deadline of ${step.deadlineSeconds}s exceeded`
					: event.error;
			if (run.status === "cancelling") {
				return {
					kind: "apply",
					closeStep: { status: "cancelled", error },
					next: { kind: "end", status: "cancelled" },
				};
			}
			const retryable = event.type === "deadline_reached" || event.retryable;
			const closeStep = { status: "failed" as const, error };
			if (retryable && current.priorFailures < step.retry.max) {
				const delaySeconds = step.retry.backoffSeconds * 2 ** current.priorFailures;
				return {
					kind: "apply",
					closeStep,
					next: { kind: "enter", stepKey: current.stepKey, delaySeconds, retry: true },
				};
			}
			const attempts = current.priorFailures + 1;
			return {
				kind: "apply",
				closeStep,
				next: {
					kind: "end",
					status: "failed",
					error: `step "${current.stepKey}" failed after ${attempts} attempt(s): ${error}`,
				},
			};
		}
	}
}
