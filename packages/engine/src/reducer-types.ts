// The vocabulary of the reducer: the state it reads, the events it decides on and the decisions it
// returns. Separate from reducer.ts so the parallel-step rules can share it without a cycle.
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
	/**
	 * While the current step is a `parallel` step: the latest attempt of each branch started in
	 * this visit. A branch that has not started yet has no entry. Empty otherwise.
	 */
	branches: readonly CurrentStep[];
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

export interface EnterBranch {
	kind: "enter_branch";
	stepKey: string;
	delaySeconds: number;
	retry: boolean;
}

export type Next =
	| { kind: "enter"; stepKey: string; delaySeconds: number; retry: boolean }
	// Starts a branch of the current parallel step without moving the run off that step.
	| EnterBranch
	| { kind: "end"; status: "succeeded" | "failed" | "rejected" | "cancelled"; error?: string }
	| { kind: "cancelling" };

export interface Closing {
	status: "succeeded" | "failed" | "cancelled" | "paused";
	output?: unknown;
	error?: string;
}

/** A closing for a step run other than the run's current one, such as a branch. */
export interface StepClosing extends Closing {
	step: CurrentStep;
}

export type Decision =
	| { kind: "ignore"; reason: string }
	| {
			kind: "apply";
			/** Closes the run's current step run. */
			closeStep?: Closing;
			/** Closes further step runs, in order. Used by parallel steps. */
			closes?: readonly StepClosing[];
			next: Next;
	  };

/** The event is well-formed but not allowed, such as an outcome the step cannot report. */
export class InvalidEventError extends Error {
	override name = "InvalidEventError";
}
