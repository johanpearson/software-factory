import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { JobLease, JobResult, WorkerEvent } from "@factory/contracts";
import { createLogger, Redactor } from "@factory/secrets";
import { describe, expect, it } from "vitest";
import { LeaseLostError, type WorkerApi } from "../api-client.ts";
import { RoleRegistry } from "./role-files.ts";
import { type RunJobDeps, runJob } from "./run-job.ts";
import { TOOL_PROFILES } from "./tool-profiles.ts";

const msg = (m: unknown) => m as SDKMessage;
const usage = {
	input_tokens: 1,
	output_tokens: 1,
	cache_read_input_tokens: 0,
	cache_creation_input_tokens: 0,
};
const result = (extra: object = {}) => ({
	type: "result",
	subtype: "success",
	is_error: false,
	result: "all done",
	duration_ms: 10,
	total_cost_usd: 0.001,
	usage,
	modelUsage: { haiku: {} },
	...extra,
});
const init = (tools: string[]) => ({ type: "system", subtype: "init", tools });
const authorTools = [...TOOL_PROFILES.author.tools];

function lease(step: object = {}, over: Partial<JobLease> = {}): JobLease {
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
		leaseExpiresAt: new Date().toISOString(),
		leaseSeconds: 60,
		...over,
	};
}

function harness(messages: unknown[], api: Partial<WorkerApi> = {}) {
	const completed: JobResult[] = [];
	const events: WorkerEvent[] = [];
	const sessions: { prompt: string; cwd?: string }[] = [];
	const fullApi: WorkerApi = {
		lease: async () => ({ job: null }),
		heartbeat: async () => ({ leaseExpiresAt: new Date().toISOString(), cancelRequested: false }),
		postEvents: async (_id, e) => void events.push(...e),
		complete: async (_id, r) => {
			completed.push(r);
			return { applied: true };
		},
		requestApproval: async () => ({ approvalId: "a", status: "pending", decisionReason: null }),
		getApproval: async () => ({ approvalId: "a", status: "pending", decisionReason: null }),
		...api,
	};
	const deps: RunJobDeps = {
		api: fullApi,
		roles: new RoleRegistry(
			new Map([
				["product_manager", { profile: "author", model: "sonnet", prompt: "You are a PM." }],
			]),
		),
		startSession: ({ prompt, options }) => {
			sessions.push({ prompt, cwd: options.cwd });
			return (async function* () {
				for (const m of messages) yield msg(m);
			})();
		},
		workerEnv: { PATH: "/usr/bin", HOME: "/home/op" },
		repoDir: "/home/op/repo",
		workspacesRoot: "/home/op/factory/workspaces",
		log: createLogger({ name: "test", redactor: new Redactor(), level: "silent" }),
		prepareWorktree: async ({ runId, workspacesRoot }) => ({
			path: `${workspacesRoot}/${runId}`,
			branch: `factory/run-${runId}`,
		}),
		listWorkspaces: () => [],
	};
	return { deps, completed, events, sessions };
}

describe("runJob", () => {
	it("runs the session in the run's worktree and reports a completed outcome with usage", async () => {
		const h = harness([init(authorTools), result()]);
		await runJob(lease(), h.deps);
		expect(h.completed).toEqual([
			{ status: "completed", outcome: "done", output: { result: "all done" } },
		]);
		expect(h.sessions[0]?.cwd).toBe(
			"/home/op/factory/workspaces/22222222-2222-4222-8222-222222222222",
		);
		expect(h.events.map((e) => e.kind)).toContain("usage");
	});

	it("uses the outcome line for steps with several outcomes", async () => {
		const h = harness([init(authorTools), result({ result: "text\nOUTCOME: blocked" })]);
		await runJob(lease({ outcomes: ["done", "blocked"], next: [{ to: "$succeed" }] }), h.deps);
		expect(h.completed[0]).toMatchObject({ status: "completed", outcome: "blocked" });
	});

	it("fails without a retry when the agent names no outcome", async () => {
		const h = harness([init(authorTools), result()]);
		await runJob(lease({ outcomes: ["done", "blocked"] }), h.deps);
		expect(h.completed[0]).toMatchObject({ status: "failed", retryable: false });
	});

	describe("produces", () => {
		const produces = [{ type: "opportunity_assessment", path: "assessment.md" }];
		const inDir = (h: ReturnType<typeof harness>, path: string) => {
			h.deps.prepareWorktree = async () => ({ path, branch: "b" });
		};

		it("fails with a retry when the session ends without writing the file", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			await runJob(lease({ produces }), h.deps);
			expect(h.completed).toEqual([
				{
					status: "failed",
					error: "the step ended without producing: opportunity_assessment at assessment.md",
					retryable: true,
				},
			]);
			rmSync(dir, { recursive: true, force: true });
		});

		it("completes when the file exists", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toMatchObject({ status: "completed", outcome: "done" });
			rmSync(dir, { recursive: true, force: true });
		});
	});

	it("pauses instead of failing on a usage limit", async () => {
		const h = harness([
			init(authorTools),
			{
				type: "rate_limit_event",
				rate_limit_info: { status: "rejected", resetsAt: 1_800_000_000 },
			},
			result({ subtype: "error_during_execution", is_error: true, errors: ["limit"] }),
		]);
		await runJob(lease(), h.deps);
		expect(h.completed[0]).toEqual({
			status: "paused",
			reason: "Subscription usage limit reached",
			resumeAt: new Date(1_800_000_000_000).toISOString(),
		});
	});

	it("fails non-retryably when the session has a tool outside its profile", async () => {
		const h = harness([init([...authorTools, "Agent"]), result()]);
		await runJob(lease(), h.deps);
		expect(h.completed[0]).toMatchObject({ status: "failed", retryable: false });
	});

	it("fails non-retryably for a role with no tool profile, without starting a session", async () => {
		const h = harness([]);
		await runJob(lease({ role: "mystery" }), h.deps);
		expect(h.completed[0]).toMatchObject({ status: "failed", retryable: false });
		expect(h.sessions).toHaveLength(0);
	});

	it("fails non-retryably when the leased step is malformed", async () => {
		const h = harness([]);
		await runJob(lease({ type: "approval" }), h.deps);
		expect(h.completed[0]).toMatchObject({ status: "failed", retryable: false });
	});

	it("reports a failed session as retryable", async () => {
		const h = harness([
			init(authorTools),
			result({ subtype: "error_max_turns", is_error: true, errors: [] }),
		]);
		await runJob(lease(), h.deps);
		expect(h.completed[0]).toMatchObject({ status: "failed", retryable: true });
	});

	it("reports cancelled when the heartbeat says the run was cancelled", async () => {
		const h = harness([init(authorTools), result()], {
			heartbeat: async () => ({ leaseExpiresAt: new Date().toISOString(), cancelRequested: true }),
		});
		// A session that outlives one heartbeat interval (1 s minimum).
		h.deps.startSession = () =>
			(async function* () {
				yield msg(init(authorTools));
				await new Promise((r) => setTimeout(r, 1300));
				yield msg(result());
			})();
		await runJob(lease({}, { leaseSeconds: 3 }), h.deps);
		expect(h.completed).toEqual([{ status: "cancelled" }]);
	});

	it("posts nothing once the lease is lost", async () => {
		const h = harness([init(authorTools), result()], {
			postEvents: async () => {
				throw new LeaseLostError("gone");
			},
		});
		await runJob(lease(), h.deps);
		expect(h.completed).toEqual([]);
	});

	it("survives a failing completion call", async () => {
		const h = harness([init(authorTools), result()], {
			complete: async () => {
				throw new Error("api down");
			},
		});
		await expect(runJob(lease(), h.deps)).resolves.toBeUndefined();
	});
});
