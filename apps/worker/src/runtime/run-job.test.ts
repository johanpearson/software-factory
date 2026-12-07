import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { type JobLease, JobResult, type WorkerEvent } from "@factory/contracts";
import { createLogger, createSecretResolver, envSource, Redactor } from "@factory/secrets";
import { describe, expect, it } from "vitest";
import { LeaseLostError, type WorkerApi } from "../api-client.ts";
import { createGitPublisher } from "./publish-artefacts.ts";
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
			{ status: "completed", outcome: "done", output: { result: "all done" }, artefacts: [] },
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

	describe("step variables (#17)", () => {
		const IDEA = "0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";
		const templated = {
			instructions: "Write ideas/{ideaId}/assessment.md",
			produces: [{ type: "opportunity_assessment", path: "ideas/{ideaId}/assessment.md" }],
		};

		it("gives the session the expanded instructions", async () => {
			const h = harness([init(authorTools), result()]);
			h.deps.publisher = { publish: async () => ({ artefacts: [], leftOut: [] }) };
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			h.deps.prepareWorktree = async () => ({ path: dir, branch: "b" });
			mkdirSync(join(dir, "ideas", IDEA), { recursive: true });
			writeFileSync(
				join(dir, "ideas", IDEA, "assessment.md"),
				"---\nverdict: pursue\nscore: 70\n---\n# A\n",
			);
			await runJob(lease(templated, { runContext: { ideaId: IDEA } }), h.deps);
			expect(h.sessions[0]?.prompt).toContain(`Write ideas/${IDEA}/assessment.md`);
			expect(h.completed[0]).toMatchObject({ status: "completed" });
		});

		it("fails without a retry, and without a session, when the context has no idea id", async () => {
			const h = harness([init(authorTools), result()]);
			await runJob(lease(templated), h.deps);
			expect(h.completed[0]).toMatchObject({ status: "failed", retryable: false });
			expect(h.sessions).toEqual([]);
		});
	});

	describe("artefact content checks (#17)", () => {
		const produces = [{ type: "opportunity_assessment", path: "assessment.md" }];
		const run = async (content: string) => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), content);
			const h = harness([init(authorTools), result()]);
			h.deps.prepareWorktree = async () => ({ path: dir, branch: "b" });
			let published = false;
			h.deps.publisher = {
				publish: async () => {
					published = true;
					return { artefacts: [], leftOut: [] };
				},
			};
			await runJob(lease({ produces }), h.deps);
			return { done: h.completed[0], published };
		};

		it("commits an assessment whose front matter is valid", async () => {
			const { done, published } = await run("---\nverdict: park\nscore: 40\n---\n# A\n");
			expect(done).toMatchObject({ status: "completed" });
			expect(published).toBe(true);
		});

		it("fails with a retry, and commits nothing, when the verdict is not one of the three", async () => {
			const { done, published } = await run("---\nverdict: maybe\nscore: 40\n---\n# A\n");
			expect(done).toMatchObject({ status: "failed", retryable: true });
			expect(JSON.stringify(done)).toMatch(/assessment\.md: front matter: verdict/);
			expect(published).toBe(false);
		});
	});

	describe("produces", () => {
		const produces = [{ type: "demo_brief", path: "assessment.md" }];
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
					error: "the step ended without producing: demo_brief at assessment.md",
					retryable: true,
				},
			]);
			rmSync(dir, { recursive: true, force: true });
		});

		const ref = {
			type: "demo_brief",
			repo: "me/incubator",
			path: "assessment.md",
			commitSha: "a".repeat(40),
			contentHash: "sha256:x",
		};

		it("completes with the references the publisher returns", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			h.deps.publisher = { publish: async () => ({ artefacts: [ref], leftOut: [] }) };
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toMatchObject({
				status: "completed",
				outcome: "done",
				artefacts: [ref],
			});
			rmSync(dir, { recursive: true, force: true });
		});

		it("reports the pull request next to the agent's message, so the approval can show it (#87)", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			h.deps.publisher = {
				publish: async () => ({
					artefacts: [ref],
					leftOut: [],
					pullRequestUrl: "https://github.com/me/incubator/pull/4",
				}),
			};
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toMatchObject({
				status: "completed",
				output: { result: "all done", pullRequestUrl: "https://github.com/me/incubator/pull/4" },
			});
			rmSync(dir, { recursive: true, force: true });
		});

		it("still completes, without a link, when the pull request could not be opened", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			h.deps.publisher = {
				publish: async () => ({
					artefacts: [ref],
					leftOut: [],
					pullRequestError: "GitHub answered 403",
				}),
			};
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toEqual({
				status: "completed",
				outcome: "done",
				output: { result: "all done" },
				artefacts: [ref],
			});
			rmSync(dir, { recursive: true, force: true });
		});

		it("fails without a retry when the worker has no publisher", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toMatchObject({ status: "failed", retryable: false });
			rmSync(dir, { recursive: true, force: true });
		});

		it("fails with a retry when publishing fails, and the error holds no token", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			h.deps.publisher = {
				publish: async () => {
					throw new Error("git push failed: could not resolve host");
				},
			};
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toMatchObject({
				status: "failed",
				retryable: true,
				error: "could not publish the artefacts: git push failed: could not resolve host",
			});
			rmSync(dir, { recursive: true, force: true });
		});

		it("a role without Bash ends with a committed, pushed file", async () => {
			expect(authorTools).not.toContain("Bash");
			const root = mkdtempSync(join(tmpdir(), "job-e2e-"));
			const git = (cwd: string, ...a: string[]) =>
				execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
			const remote = join(root, "remote.git");
			const repo = join(root, "repo");
			mkdirSync(repo);
			git(root, "init", "-q", "--bare", "-b", "main", remote);
			git(repo, "init", "-q", "-b", "main");
			git(repo, "config", "user.email", "o@example.com");
			git(repo, "config", "user.name", "O");
			git(repo, "config", "commit.gpgsign", "false");
			writeFileSync(join(repo, "README.md"), "x\n");
			git(repo, "add", ".");
			git(repo, "commit", "-q", "-m", "init");

			const redactor = new Redactor();
			const token = await createSecretResolver({
				sources: [envSource({ FACTORY_WORKER_GITHUB_TOKEN: "ghp_e2e_token_0123456789" })],
				redactor,
			}).require("FACTORY_WORKER_GITHUB_TOKEN");
			const h = harness([init(authorTools), result()]);
			delete h.deps.prepareWorktree; // the real worktree, from the real repo
			h.deps.repoDir = repo;
			h.deps.workspacesRoot = join(root, "workspaces");
			h.deps.publisher = createGitPublisher({
				repo: "me/incubator",
				token,
				redact: (t) => redactor.redact(t),
				remoteUrl: () => remote,
			});
			// The session has only file tools: the "agent" writes the document and nothing else.
			h.deps.startSession = ({ options }) =>
				(async function* () {
					writeFileSync(join(options.cwd ?? "", "assessment.md"), "# Assessment\n");
					yield msg(init(authorTools));
					yield msg(result());
				})();

			await runJob(lease({ produces }), h.deps);

			const done = h.completed[0];
			if (done?.status !== "completed") throw new Error(JSON.stringify(done));
			const sha = git(remote, "rev-parse", "factory/run-22222222-2222-4222-8222-222222222222");
			expect(done.artefacts).toMatchObject([{ path: "assessment.md", commitSha: sha }]);
			expect(git(remote, "show", `${sha}:assessment.md`)).toBe("# Assessment");
			rmSync(root, { recursive: true, force: true });
		}, 30_000); // real git, many processes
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

	// An absurd reset time must still be a pause: a failure would spend one of the step's retries.
	it.each([
		["not a number", Number.NaN],
		["far in the future", 1e12],
	])(
		"still pauses, with a time the API accepts, when the reset time is %s",
		async (_n, resetsAt) => {
			const h = harness([
				init(authorTools),
				{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt } },
				result({ subtype: "error_during_execution", is_error: true, errors: ["limit"] }),
			]);
			await runJob(lease(), h.deps);
			expect(h.completed[0]).toMatchObject({ status: "paused" });
			expect(JobResult.safeParse(h.completed[0]).success).toBe(true);
		},
	);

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
