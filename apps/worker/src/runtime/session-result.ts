import type { SessionOutcome } from "@factory/ai-gateway";
import type { JobResult, ProducedArtefact } from "@factory/contracts";
import { pickOutcome } from "./outcome.ts";
import { toResumeAt } from "./resume-at.ts";

export const failed = (error: string, retryable: boolean): JobResult => ({
	status: "failed",
	error: error.slice(0, 4000),
	retryable,
});

/** Maps how the session ended, and what it left on disk, to the job's result. */
export function toResult(
	outcome: SessionOutcome,
	outcomes: readonly string[],
	findMissing: () => ProducedArtefact[],
): JobResult {
	switch (outcome.kind) {
		case "completed": {
			// The agent's final message is a claim; the files are the evidence (Phase 1a demo, #42).
			const missing = findMissing();
			if (missing.length > 0) {
				const list = missing.map((m) => `${m.type} at ${m.path}`).join(", ");
				return failed(`the step ended without producing: ${list}`, true);
			}
			const picked = pickOutcome(outcomes, outcome.result);
			if (!picked) {
				// A retry would hit the same ambiguity, so do not spend one.
				return failed(`the agent did not end with an OUTCOME line (${outcomes.join(", ")})`, false);
			}
			return {
				status: "completed",
				outcome: picked,
				output: { result: outcome.result },
				artefacts: [],
			};
		}
		case "usage_limit":
			return {
				status: "paused",
				reason: "Subscription usage limit reached",
				resumeAt: toResumeAt(outcome.resetsAt),
			};
		case "failed":
			return failed(outcome.error, true);
	}
}
