import {
	DEFAULT_PAUSE_SECONDS,
	type JobResult,
	MAX_PAUSE_SECONDS,
	MIN_PAUSE_SECONDS,
} from "@factory/contracts";
import type { EngineEvent } from "./reducer.ts";

/** Seconds until a paused step runs again, kept inside sane bounds. */
function pauseDelaySeconds(now: Date, resumeAt: string | undefined): number {
	if (!resumeAt) return DEFAULT_PAUSE_SECONDS;
	const seconds = Math.ceil((new Date(resumeAt).getTime() - now.getTime()) / 1000);
	// The HTTP boundary only accepts ISO times, but this must hold for any caller:
	// NaN would pass through min and max unchanged and reach the queue.
	if (Number.isNaN(seconds)) return DEFAULT_PAUSE_SECONDS;
	return Math.min(MAX_PAUSE_SECONDS, Math.max(MIN_PAUSE_SECONDS, seconds));
}

export function engineEventFor(stepRunId: string, reported: JobResult, now: Date): EngineEvent {
	switch (reported.status) {
		case "completed":
			return {
				type: "step_completed",
				stepRunId,
				outcome: reported.outcome,
				output: reported.output,
			};
		case "failed":
			return {
				type: "step_failed",
				stepRunId,
				error: reported.error,
				retryable: reported.retryable,
			};
		case "cancelled":
			return { type: "cancel_acknowledged", stepRunId };
		case "paused":
			return {
				type: "step_paused",
				stepRunId,
				reason: reported.reason,
				delaySeconds: pauseDelaySeconds(now, reported.resumeAt),
			};
	}
}
