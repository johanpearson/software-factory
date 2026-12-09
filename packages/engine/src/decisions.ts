// Small constructors for decisions, shared by the reducer and the parallel-step rules. They are
// exported as one object because they are one vocabulary; callers destructure what they use.
import type {
	Closing,
	CurrentStep,
	Decision,
	EnterBranch,
	Next,
	StepClosing,
	StepStatus,
} from "./reducer-types.ts";

const activeStep: readonly StepStatus[] = ["pending", "queued", "running", "waiting_approval"];

/** Which step to enter, and when. A retry is labelled so the run log can tell it from a first visit. */
interface Entry {
	stepKey: string;
	delaySeconds?: number;
	retry?: boolean;
}

const isActive = (step: CurrentStep): boolean => activeStep.includes(step.status);

const ignore = (reason: string): Decision => ({ kind: "ignore", reason });

const apply = (next: Next, closeStep?: Closing, closes?: readonly StepClosing[]): Decision => ({
	kind: "apply",
	next,
	...(closeStep ? { closeStep } : {}),
	...(closes ? { closes } : {}),
});

const endRun = (status: "succeeded" | "failed" | "rejected" | "cancelled", error?: string): Next =>
	error === undefined ? { kind: "end", status } : { kind: "end", status, error };

const enter = ({ stepKey, delaySeconds = 0, retry = false }: Entry): Next => ({
	kind: "enter",
	stepKey,
	delaySeconds,
	retry,
});

const enterBranch = (entry: Entry): EnterBranch => ({
	...(enter(entry) as Extract<Next, { kind: "enter" }>),
	kind: "enter_branch",
});

/** `$`-prefixed targets end the run; the two failing ones say which step and outcome did it. */
function endingTransition(ended: {
	target: string;
	stepKey: string;
	outcome: string;
}): Next | null {
	const because = `step "${ended.stepKey}" ended the run with outcome "${ended.outcome}"`;
	if (ended.target === "$succeed") return endRun("succeeded");
	if (ended.target === "$fail") return endRun("failed", because);
	if (ended.target === "$reject") return endRun("rejected", because);
	return null;
}

export const decisions = {
	activeStep,
	isActive,
	ignore,
	apply,
	endRun,
	enter,
	enterBranch,
	endingTransition,
};
