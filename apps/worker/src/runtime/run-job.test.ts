import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobResult } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { LeaseLostError } from "../api-client.ts";
import { runJob } from "./run-job.ts";
import { authorTools, harness, init, msg, result } from "./run-job-harness.ts";
import { lease } from "./run-job-lease.ts";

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
