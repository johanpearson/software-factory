import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { RoleRegistry } from "@factory/ai-gateway";
import type { JobLease, JobResult } from "@factory/contracts";
import { createLogger, Redactor } from "@factory/secrets";
import { describe, expect, it } from "vitest";
import { LeaseLostError, type WorkerApi } from "../api-client.ts";
import { KeyedLock } from "./keyed-lock.ts";
import { type RunJobDeps, runJob } from "./run-job.ts";
import { createSubscriptionRuntime } from "./subscription/subscription-runtime.ts";
import { TOOL_PROFILES } from "./tool-profiles.ts";

// What a job reports and drops when the API or the publisher misbehaves. The happy paths and the
// session outcomes are in run-job.test.ts.

const msg = (m: unknown) => m as SDKMessage;
const init = { type: "system", subtype: "init", tools: [...TOOL_PROFILES.author.tools] };
const done = {
	type: "result",
	subtype: "success",
	is_error: false,
	result: "all done",
	duration_ms: 10,
	total_cost_usd: 0.001,
	usage: {
		input_tokens: 1,
		output_tokens: 1,
		cache_read_input_tokens: 0,
		cache_creation_input_tokens: 0,
	},
	modelUsage: { haiku: {} },
};

const lease = (step: object = {}): JobLease => ({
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
	leaseSeconds: 3,
});

function setup(api: Partial<WorkerApi>, session: { delayMs: number }) {
	const completed: JobResult[] = [];
	const deps: RunJobDeps = {
		api: {
			lease: async () => ({ job: null }),
			heartbeat: async () => ({ leaseExpiresAt: new Date().toISOString(), cancelRequested: false }),
			postEvents: async () => undefined,
			complete: async (_id, r) => {
				completed.push(r);
				return { applied: true };
			},
			requestApproval: async () => ({ approvalId: "a", status: "pending", decisionReason: null }),
			getApproval: async () => ({ approvalId: "a", status: "pending", decisionReason: null }),
			...api,
		},
		roles: new RoleRegistry(
			new Map([["product_manager", { profile: "author", model: "sonnet", prompt: "PM" }]]),
		),
		runtime: createSubscriptionRuntime({
			workerEnv: { PATH: "/usr/bin", HOME: "/home/op" },
			startSession: () =>
				(async function* () {
					yield msg(init);
					await new Promise((r) => setTimeout(r, session.delayMs));
					yield msg(done);
				})(),
		}),
		repoDir: "/home/op/repo",
		workspacesRoot: "/home/op/factory/workspaces",
		log: createLogger({ name: "test", redactor: new Redactor(), level: "silent" }),
		lock: new KeyedLock(),
		prepareWorktree: async ({ runId, workspacesRoot }) => ({
			path: `${workspacesRoot}/${runId}`,
			branch: `factory/run-${runId}`,
		}),
		listWorkspaces: () => [],
	};
	return { deps, completed };
}

describe("heartbeat failures", () => {
	// The heartbeat runs every second at the shortest, so the session must outlive one beat.
	const SLOW = { delayMs: 1300 };

	it("keeps the job going when a heartbeat fails for a reason other than the lease", async () => {
		const h = setup(
			{
				heartbeat: async () => {
					throw new Error("network blip");
				},
			},
			SLOW,
		);
		await runJob(lease(), h.deps);
		expect(h.completed[0]).toMatchObject({ status: "completed" });
	});

	it("drops the result when a heartbeat says the lease is lost", async () => {
		const h = setup(
			{
				heartbeat: async () => {
					throw new LeaseLostError("taken");
				},
			},
			SLOW,
		);
		await runJob(lease(), h.deps);
		expect(h.completed).toEqual([]);
	});
});

describe("publishing", () => {
	it("warns about files the publisher left out, and still completes", async () => {
		const dir = mkdtempSync(join(tmpdir(), "job-"));
		writeFileSync(join(dir, "assessment.md"), "# Assessment");
		const h = setup({}, { delayMs: 0 });
		const warnings: unknown[] = [];
		const log = { info() {}, error() {}, warn: (data: unknown) => warnings.push(data) };
		h.deps.log = Object.assign(log, { child: () => log }) as unknown as RunJobDeps["log"];
		h.deps.prepareWorktree = async () => ({ path: dir, branch: "b" });
		h.deps.publisher = {
			publish: async () => ({ artefacts: [], leftOut: ["notes.txt"] }),
		};
		await runJob(lease({ produces: [{ type: "demo_brief", path: "assessment.md" }] }), h.deps);
		expect(h.completed[0]).toMatchObject({ status: "completed" });
		expect(warnings).toContainEqual({ leftOut: ["notes.txt"] });
		rmSync(dir, { recursive: true, force: true });
	});
});
