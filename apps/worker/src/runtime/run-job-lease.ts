import type { JobLease } from "@factory/contracts";

export function lease(step: object = {}, over: Partial<JobLease> = {}): JobLease {
	return {
		stepRunId: "11111111-1111-4111-8111-111111111111",
		runId: "22222222-2222-4222-8222-222222222222",
		stepKey: "draft",
		attempt: 1,
		step: {
			type: "agent_task",
			role: "product_manager",
			instructions: "Draft it.",
			outcomes: ["done"],
			retry: { max: 1, backoffSeconds: 60 },
			deadlineSeconds: 3600,
			next: [{ to: "$succeed" }],
			...step,
		},
		runContext: {},
		execution: { runtimeProfile: "claude-code/subscription", model: "sonnet" },
		leaseExpiresAt: new Date().toISOString(),
		leaseSeconds: 60,
		...over,
	};
}
