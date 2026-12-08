import { randomUUID } from "node:crypto";
import type { WorkflowDefinitionInput } from "@factory/contracts";
import type { WorkflowEngine } from "../src/index.ts";
import { operator } from "./helpers.ts";

/** Definitions share one database across test files, so every key is unique. */
export const uniqueKey = (name: string) => `test.${name}.${randomUUID().slice(0, 8)}`;

export function draftReviewDefinition(key: string, version = 1) {
	return {
		key,
		version,
		start: "draft",
		steps: {
			draft: {
				type: "agent_task",
				role: "product_manager",
				instructions: "Draft the brief.",
				retry: { max: 1, backoffSeconds: 1 },
				next: [{ to: "review" }],
			},
			review: {
				type: "approval",
				kind: "stage_gate",
				risk: "medium",
				requestedAction: "Approve the brief",
				reason: "Stage gate",
				next: [
					{ when: { outcome: "approved" }, to: "$succeed" },
					{ when: { outcome: "changes_requested" }, to: "draft" },
					{ when: { outcome: "rejected" }, to: "$reject" },
				],
			},
		},
	} satisfies WorkflowDefinitionInput;
}

/** Registers the draft-review definition under a fresh key and starts a run on it. */
export async function startDraftReviewRun(
	engine: WorkflowEngine,
	name: string,
): Promise<{ key: string; runId: string }> {
	const key = uniqueKey(name);
	await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
	const { runId } = await engine.runs.start({ definitionKey: key }, operator);
	return { key, runId };
}
