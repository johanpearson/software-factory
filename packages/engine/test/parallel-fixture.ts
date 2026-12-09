import type { WorkflowDefinitionInput } from "@factory/contracts";

const branch = (retryMax = 1) => ({
	type: "agent_task" as const,
	role: "ux_researcher",
	instructions: "Work.",
	retry: { max: retryMax, backoffSeconds: 1 },
	next: [{ to: "$join" }],
});

/** `fan` runs `prd` then `personas` as branches; `review` follows the join. */
export function parallelDefinition(key: string, retryMax = 1) {
	return {
		key,
		version: 1,
		start: "fan",
		steps: {
			fan: { type: "parallel", branches: ["prd", "personas"], next: [{ to: "review" }] },
			prd: branch(retryMax),
			personas: branch(retryMax),
			review: {
				type: "approval",
				kind: "stage_gate",
				risk: "low",
				requestedAction: "Approve",
				reason: "Gate",
				next: [
					{ when: { outcome: "approved" }, to: "$succeed" },
					{ when: { outcome: "changes_requested" }, to: "fan" },
					{ to: "$reject" },
				],
			},
		},
	} satisfies WorkflowDefinitionInput;
}
