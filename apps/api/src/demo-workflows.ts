// The demo workflows `seed:demo` starts. They live apart from the script so the version check
// (test/workflow-versions.test.ts) can hash them without starting a run. Changing one means
// raising its `version`, as for the files in ai/workflows/.

export const approvalOnly = {
	key: "demo.approval",
	version: 2,
	start: "review",
	steps: {
		review: {
			type: "approval",
			kind: "stage_gate",
			risk: "low",
			requestedAction: "Approve the demo brief",
			reason: "Seeded by seed:demo to try the dashboard",
			next: [
				{ when: { outcome: "approved" }, to: "$succeed" },
				{ when: { outcome: "changes_requested" }, to: "review" },
				{ when: { outcome: "rejected" }, to: "$reject" },
			],
		},
	},
} as const;

// The Phase 1a exit workflow (ADR 0004). `backend_developer` is used because its tool profile can
// run `git commit`; the author profiles cannot, and the worker does not commit for them yet.
export const agentThenApproval = {
	key: "demo.agent_task",
	// v2: asks for the Write tool and two separate git commands. One compound shell command
	// is not covered by the profile's pre-approved rules and stops at the approvals inbox.
	// v3: a rejection ends the run as rejected (#111).
	version: 3,
	start: "write",
	steps: {
		write: {
			type: "agent_task",
			role: "backend_developer",
			instructions: [
				"Use the Write tool to create the file docs/demo-brief.md in the current directory.",
				"It is a short product brief for an imaginary tool that tells a solo developer which of their GitHub issues to do next: one title line, one paragraph, and three bullet points.",
				"Then run `git add docs/demo-brief.md` as one command, and after it finishes run `git commit -m 'docs: add demo brief'` as a second, separate command. Do not chain commands or use heredocs.",
				"Finish by naming the file and the commit message in one sentence.",
			].join("\n"),
			next: [{ to: "review" }],
		},
		review: {
			type: "approval",
			kind: "stage_gate",
			risk: "low",
			requestedAction: "Approve the agent's demo brief",
			reason:
				"The agent wrote docs/demo-brief.md and committed it on this run's branch (factory/run-<run id>) in the demo repository. Read it there before you decide.",
			next: [
				{ when: { outcome: "approved" }, to: "$succeed" },
				{ when: { outcome: "changes_requested" }, to: "write" },
				{ when: { outcome: "rejected" }, to: "$reject" },
			],
		},
	},
} as const;

// Checks the worker's commit and push (#51). `product_manager` has no Bash, so the only way the
// file reaches git is the worker committing it. Needs FACTORY_INCUBATOR_REPO and
// FACTORY_WORKER_GITHUB_TOKEN in the worker's env file, and FACTORY_REPO_DIR set to a clone of
// the incubator. The author profile pre-approves exactly the paths the step declares in `produces`.
export const artefactThenApproval = {
	key: "demo.artefact",
	// v4: a rejection ends the run as rejected (#111).
	version: 4,
	start: "write",
	steps: {
		write: {
			type: "agent_task",
			role: "product_manager",
			instructions: [
				"Use the Write tool to create the file docs/demo/brief.md in the current directory.",
				"It is a short product brief for an imaginary tool that tells a solo developer which of their GitHub issues to do next: one title line, one paragraph, and three bullet points.",
				"Do not run git. The worker commits the file for you. Finish by naming the file in one sentence.",
			].join("\n"),
			produces: [{ type: "demo_brief", path: "docs/demo/brief.md" }],
			next: [{ to: "review" }],
		},
		review: {
			type: "approval",
			kind: "stage_gate",
			risk: "low",
			requestedAction: "Approve the demo brief",
			bind: "write",
			reason:
				"Seeded by seed:demo artefact. Check that factory/run-<run id> exists in the incubator.",
			next: [
				{ when: { outcome: "approved" }, to: "$succeed" },
				{ when: { outcome: "changes_requested" }, to: "write" },
				{ when: { outcome: "rejected" }, to: "$reject" },
			],
		},
	},
} as const;

// For the kill test: a write outside the worktree is not pre-approved, so the session waits in
// the approvals inbox while still holding its lease. That gives the operator time to kill the
// worker. (`sleep` does not work: the sandbox allows it and the agent can background it.)
export const agentSlow = {
	...agentThenApproval,
	key: "demo.agent_task_slow",
	// v3: it inherits the steps of demo.agent_task, which changed in v3 (#111).
	version: 3,
	steps: {
		...agentThenApproval.steps,
		write: {
			...agentThenApproval.steps.write,
			instructions: [
				"First use the Write tool to create the file /tmp/kill-test.txt containing the word ok. Do nothing else until that tool call has been answered.",
				agentThenApproval.steps.write.instructions,
			].join("\n"),
		},
	},
} as const;

/** Every demo definition, for the version manifest. */
export const demoWorkflows = [
	approvalOnly,
	agentThenApproval,
	artefactThenApproval,
	agentSlow,
] as const;
