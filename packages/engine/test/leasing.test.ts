// Worker enrolment and job leasing (issue #10): the pull protocol's guarantees at engine level.
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Actor, LeaseLostError, WorkflowEngine } from "../src/index.ts";
import { agentJob } from "./agent-job.ts";
import { draftReviewDefinition, uniqueKey } from "./draft-review.ts";
import { eventTypes } from "./event-types.ts";
import { appRoleUrl, operator } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { runRow } from "./run-row.ts";
import { currentStep, steps } from "./step-queries.ts";
import { waitFor } from "./wait-for.ts";

let db: pg.Client;
let engine: WorkflowEngine;
// Moved by tests instead of sleeping; the engine reads it for every lease decision.
let clockMs = Date.now();
const LEASE_SECONDS = 30;

beforeAll(async () => {
	db = await ownerClient();
	engine = new WorkflowEngine({
		connectionString: appRoleUrl(),
		pollingIntervalSeconds: 0.5,
		leaseSeconds: LEASE_SECONDS,
		leaseSweepSeconds: 0, // tests sweep explicitly
		now: () => new Date(clockMs),
	});
	await engine.start();
});

afterAll(async () => {
	await engine?.stop();
	await db?.end();
});

async function enrolWorker(name = "wsl") {
	const { code } = await engine.workers.createEnrolmentCode(operator);
	return engine.workers.enrol({
		code,
		name,
		capabilities: { runtimeProfiles: [], tools: [] },
	});
}

/** A run parked on its first agent step, queued for a worker. */
async function queuedRun() {
	const key = uniqueKey("lease");
	await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
	const { runId } = await engine.runs.start({ definitionKey: key }, operator);
	return { runId, key };
}

/** Leases jobs until it gets one for this run; the queue is shared with other test files. */
async function leaseFor(workerId: string, runId: string) {
	return waitFor(async () => {
		const job = await engine.workers.leaseJob(workerId);
		return job?.runId === runId ? job : undefined;
	});
}

/** A worker holding the lease on a fresh run's first step. */
async function heldStep() {
	const { workerId } = await enrolWorker();
	const { runId } = await queuedRun();
	const job = await leaseFor(workerId, runId);
	return { runId, job, workerId, holder: { stepRunId: job.stepRunId, workerId } };
}

const usageReport = (over: Record<string, unknown> = {}) => ({
	billingType: "subscription" as const,
	provider: "anthropic",
	runtimeProfile: "claude-code/subscription",
	role: "product_manager",
	model: "claude-haiku",
	inputTokens: 5,
	outputTokens: 7,
	cacheReadTokens: 2,
	cacheWriteTokens: 1,
	estimatedCostUsd: 0.015,
	durationMs: 900,
	success: true,
	...over,
});

const asWorker = (workerId: string): Actor => ({ type: "worker", id: workerId });

describe("enrolment", () => {
	it("exchanges a one-time code for a token, once", async () => {
		const { code } = await engine.workers.createEnrolmentCode(operator);
		const request = { code, name: "wsl", capabilities: { runtimeProfiles: [], tools: [] } };
		const { workerId, token } = await engine.workers.enrol(request);
		expect(await engine.workers.authenticate(token)).toEqual({ workerId });
		await expect(engine.workers.enrol(request)).rejects.toThrow(/invalid, used or expired/);
	});

	it("stores only hashes of the code and the token", async () => {
		const { code } = await engine.workers.createEnrolmentCode(operator);
		const { token } = await engine.workers.enrol({
			code,
			name: "hashes",
			capabilities: { runtimeProfiles: [], tools: [] },
		});
		const { rows } = await db.query(
			"select (select count(*) from worker where token_hash = $1) as raw_token, (select count(*) from worker_enrolment where code_hash = $2) as raw_code",
			[token, code],
		);
		expect(rows[0]).toEqual({ raw_token: "0", raw_code: "0" });
	});

	it("refuses an expired code", async () => {
		const { code } = await engine.workers.createEnrolmentCode(operator, 60);
		clockMs += 61_000;
		await expect(
			engine.workers.enrol({
				code,
				name: "late",
				capabilities: { runtimeProfiles: [], tools: [] },
			}),
		).rejects.toThrow(/invalid, used or expired/);
	});

	it("lets only the operator create codes and revoke workers", async () => {
		await expect(engine.workers.createEnrolmentCode(asWorker("x"))).rejects.toThrow(
			/cannot create/,
		);
		const { workerId } = await enrolWorker();
		await expect(engine.workers.revoke(workerId, asWorker(workerId))).rejects.toThrow(
			/cannot revoke/,
		);
	});
});

describe("leasing", () => {
	it("moves the step to running and records the lease", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);

		expect(job.stepKey).toBe("draft");
		expect(job.attempt).toBe(1);
		expect(new Date(job.leaseExpiresAt).getTime()).toBe(clockMs + LEASE_SECONDS * 1000);
		expect((await currentStep(db, runId)).status).toBe("running");
		expect(await eventTypes(db, runId)).toContain("step.leased");
		const { rows } = await db.query(
			"select worker_id, ended_at from job_lease where step_run_id = $1",
			[job.stepRunId],
		);
		expect(rows).toEqual([{ worker_id: workerId, ended_at: null }]);
	});

	it("does not give one step to two workers", async () => {
		const a = await enrolWorker("a");
		const b = await enrolWorker("b");
		const { runId } = await queuedRun();
		const job = await leaseFor(a.workerId, runId);
		// Nothing else for this run is queued, so b can never get this step.
		for (let i = 0; i < 3; i++) {
			const other = await engine.workers.leaseJob(b.workerId);
			expect(other?.stepRunId).not.toBe(job.stepRunId);
		}
	});

	it("extends the lease on heartbeat and refuses another worker's heartbeat", async () => {
		const a = await enrolWorker("a");
		const b = await enrolWorker("b");
		const { runId } = await queuedRun();
		const job = await leaseFor(a.workerId, runId);

		clockMs += 20_000;
		const beat = await engine.workers.heartbeat({ stepRunId: job.stepRunId, workerId: a.workerId });
		expect(new Date(beat.leaseExpiresAt).getTime()).toBe(clockMs + LEASE_SECONDS * 1000);
		expect(beat.cancelRequested).toBe(false);
		await expect(
			engine.workers.heartbeat({ stepRunId: job.stepRunId, workerId: b.workerId }),
		).rejects.toBeInstanceOf(LeaseLostError);
	});

	it("appends worker events to the run log", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		await engine.workers.recordEvents({ stepRunId: job.stepRunId, workerId }, [
			{ kind: "agent_message", data: { text: "hello" } },
			{ kind: "usage", data: usageReport() },
		]);
		const types = await eventTypes(db, runId);
		expect(types).toContain("worker.agent_message");
		expect(types).toContain("worker.usage");
		await expect(
			engine.workers.recordEvents(
				{ stepRunId: job.stepRunId, workerId: "00000000-0000-4000-8000-000000000000" },
				[{ kind: "note", data: {} }],
			),
		).rejects.toBeInstanceOf(LeaseLostError);
	});

	it("advances the run when the worker completes the step", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		const result = await engine.workers.finishJob(
			{ stepRunId: job.stepRunId, workerId },
			{
				status: "completed",
				outcome: "done",
				artefacts: [],
			},
		);
		expect(result).toEqual({ applied: true });
		expect((await runRow(db, runId)).status).toBe("waiting_approval");
		const { rows } = await db.query("select end_reason from job_lease where step_run_id = $1", [
			job.stepRunId,
		]);
		expect(rows).toEqual([{ end_reason: "completed" }]);
	});
});

describe("missed heartbeats", () => {
	it("expires the lease and retries the step within the retry policy", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const first = await leaseFor(workerId, runId);

		clockMs += LEASE_SECONDS * 1000 + 1;
		expect(await engine.workers.expireLeases()).toBeGreaterThanOrEqual(1);

		const [one, two] = await steps(db, runId);
		expect(one?.status).toBe("failed");
		expect(two).toMatchObject({ attempt: 2, status: "queued" });
		expect(await eventTypes(db, runId)).toContain("step.lease_expired");

		// The old holder lost its lease; its late report must change nothing.
		await expect(
			engine.workers.finishJob(
				{ stepRunId: first.stepRunId, workerId },
				{
					status: "completed",
					outcome: "done",
					artefacts: [],
				},
			),
		).rejects.toBeInstanceOf(LeaseLostError);

		// The retry is leasable after its backoff (1 s, real time: pg-boss owns startAfter).
		const retry = await leaseFor(workerId, runId);
		expect(retry.attempt).toBe(2);
		expect(retry.stepRunId).not.toBe(first.stepRunId);
	});

	it("fails the run once retries are exhausted", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		await leaseFor(workerId, runId);
		clockMs += LEASE_SECONDS * 1000 + 1;
		await engine.workers.expireLeases();
		await leaseFor(workerId, runId);
		clockMs += LEASE_SECONDS * 1000 + 1;
		await engine.workers.expireLeases();

		expect(await runRow(db, runId)).toMatchObject({ status: "failed" });
		expect((await currentStep(db, runId)).status).toBe("failed");
	});

	it("keeps a lease that heartbeated in time", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		clockMs += LEASE_SECONDS * 1000 - 1000;
		await engine.workers.heartbeat({ stepRunId: job.stepRunId, workerId });
		clockMs += LEASE_SECONDS * 1000 - 1000;
		await engine.workers.expireLeases();
		expect((await currentStep(db, runId)).status).toBe("running");
	});
});

describe("revocation", () => {
	it("rejects the token and requeues the worker's step", async () => {
		const { workerId, token } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);

		await engine.workers.revoke(workerId, operator);

		expect(await engine.workers.authenticate(token)).toBeNull();
		const [one, two] = await steps(db, runId);
		expect(one?.status).toBe("failed");
		expect(two?.status).toBe("queued");
		const { rows } = await db.query("select end_reason from job_lease where step_run_id = $1", [
			job.stepRunId,
		]);
		expect(rows).toEqual([{ end_reason: "revoked" }]);
	});

	it("is safe to repeat and rejects an unknown worker", async () => {
		const { workerId } = await enrolWorker();
		await engine.workers.revoke(workerId, operator);
		await engine.workers.revoke(workerId, operator);
		await expect(
			engine.workers.revoke("00000000-0000-4000-8000-000000000000", operator),
		).rejects.toThrow(/no worker/);
	});
});

describe("cancel", () => {
	it("tells the worker through the heartbeat and ends on acknowledgement", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);

		await engine.runs.cancel(runId, "operator asked", operator);
		expect((await runRow(db, runId)).status).toBe("cancelling");
		expect(
			(await engine.workers.heartbeat({ stepRunId: job.stepRunId, workerId })).cancelRequested,
		).toBe(true);

		await engine.workers.finishJob({ stepRunId: job.stepRunId, workerId }, { status: "cancelled" });
		expect((await runRow(db, runId)).status).toBe("cancelled");
	});

	it("drops a queued job whose run was cancelled before any worker took it", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		await engine.runs.cancel(runId, "never mind", operator);
		// Cancelling withdraws the job; a worker polling now must not receive this run.
		const got = await engine.workers.leaseJob(workerId);
		expect(got?.runId).not.toBe(runId);
	});
});

describe("concurrent lease paths", () => {
	// Blast-radius check for the lock order (lease row, then run row): the sweep, the worker's
	// result and the operator's cancel hit one step together. A wrong order would deadlock
	// (Postgres error 40P01) here; any outcome that is a clean refusal is fine.
	it("never deadlocks when sweep, result and cancel race", async () => {
		const { workerId } = await enrolWorker();
		for (let i = 0; i < 8; i++) {
			const { runId } = await queuedRun();
			const job = await leaseFor(workerId, runId);
			clockMs += LEASE_SECONDS * 1000 + 1;
			const settled = await Promise.allSettled([
				engine.workers.expireLeases(),
				engine.workers.finishJob(
					{ stepRunId: job.stepRunId, workerId },
					{
						status: "completed",
						outcome: "done",
						artefacts: [],
					},
				),
				engine.runs.cancel(runId, "race", operator),
				engine.workers.revoke(workerId, operator),
			]);
			for (const r of settled) {
				if (r.status === "rejected") {
					expect((r.reason as { code?: string }).code).not.toBe("40P01");
					expect(String(r.reason)).not.toMatch(/deadlock/);
				}
			}
			// Whatever won, the step has exactly one lease and it is closed.
			const { rows } = await db.query(
				"select count(*) filter (where ended_at is null) as live from job_lease where step_run_id = $1",
				[job.stepRunId],
			);
			expect(rows[0]).toEqual({ live: "0" });
		}
	});
});

describe("usage records", () => {
	it("stores a subscription session with a notional cost and no billed cost", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		await engine.workers.recordEvents({ stepRunId: job.stepRunId, workerId }, [
			{ kind: "usage", data: usageReport() },
		]);
		const { rows } = await db.query("select * from usage_record where step_run_id = $1", [
			job.stepRunId,
		]);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			run_id: runId,
			worker_id: workerId,
			billing_type: "subscription",
			runtime_profile: "claude-code/subscription",
			input_tokens: 5,
			cache_write_tokens: 1,
			estimated_cost: "0.015000",
			billed_cost: null,
			success: true,
		});
	});

	it("writes no usage row when the batch is rejected", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		await expect(
			engine.workers.recordEvents(
				{ stepRunId: job.stepRunId, workerId: "00000000-0000-4000-8000-000000000000" },
				[{ kind: "usage", data: usageReport() }],
			),
		).rejects.toBeInstanceOf(LeaseLostError);
		const { rows } = await db.query("select 1 from usage_record where step_run_id = $1", [
			job.stepRunId,
		]);
		expect(rows).toHaveLength(0);
	});
});

describe("paused jobs", () => {
	it("requeues the step after the reset time without using a retry", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const first = await leaseFor(workerId, runId);

		const resumeAt = new Date(clockMs + 2 * 3600_000).toISOString();
		expect(
			await engine.workers.finishJob(
				{ stepRunId: first.stepRunId, workerId },
				{
					status: "paused",
					resumeAt,
					reason: "Pro usage limit reached",
				},
			),
		).toEqual({ applied: true });

		const [paused, next] = await steps(db, runId);
		expect(paused).toMatchObject({ attempt: 1, status: "paused" });
		expect(next).toMatchObject({ step_key: "draft", attempt: 2, status: "queued" });
		const { rows: leases } = await db.query(
			"select end_reason from job_lease where step_run_id = $1",
			[first.stepRunId],
		);
		expect(leases[0]).toMatchObject({ end_reason: "paused" });
		const job = await agentJob(db, next?.id as string);
		const waitSeconds = ((job?.start_after.getTime() ?? 0) - Date.now()) / 1000;
		expect(waitSeconds).toBeGreaterThan(2 * 3600 - 60);
		expect(waitSeconds).toBeLessThan(2 * 3600 + 60);
		expect((await runRow(db, runId)).status).toBe("running");

		// The retry budget (max 1) is intact: a failure after the pause still gets its retry.
		await db.query("update pgboss.job set start_after = now() where id = $1", [next?.id]);
		const second = await leaseFor(workerId, runId);
		await engine.workers.finishJob(
			{ stepRunId: second.stepRunId, workerId },
			{
				status: "failed",
				error: "boom",
				retryable: true,
			},
		);
		const attempts = await steps(db, runId);
		expect(attempts.map((a) => a.status)).toEqual(["paused", "failed", "queued"]);
		expect((await runRow(db, runId)).status).toBe("running");
	});

	it("waits at least a minute when the reset time is already past", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		await engine.workers.finishJob(
			{ stepRunId: job.stepRunId, workerId },
			{
				status: "paused",
				resumeAt: new Date(clockMs - 3600_000).toISOString(),
				reason: "limit",
			},
		);
		const [, next] = await steps(db, runId);
		const queued = await agentJob(db, next?.id as string);
		expect((queued?.start_after.getTime() ?? 0) - Date.now()).toBeGreaterThan(30_000);
	});

	it("carries the run on after the pause: the second attempt succeeds and the run reaches its gate", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const first = await leaseFor(workerId, runId);
		await engine.workers.finishJob(
			{ stepRunId: first.stepRunId, workerId },
			{
				status: "paused",
				resumeAt: new Date(clockMs + 3600_000).toISOString(),
				reason: "Subscription usage limit reached",
			},
		);
		const [, queued] = await steps(db, runId);

		// Time passes: the queue releases the job at its start time.
		await db.query("update pgboss.job set start_after = now() where id = $1", [queued?.id]);
		const second = await leaseFor(workerId, runId);
		expect(second.attempt).toBe(2);
		await engine.workers.finishJob(
			{ stepRunId: second.stepRunId, workerId },
			{
				status: "completed",
				outcome: "done",
				artefacts: [],
			},
		);

		expect((await steps(db, runId)).map((s) => `${s.step_key}:${s.attempt}:${s.status}`)).toEqual([
			"draft:1:paused",
			"draft:2:succeeded",
			"review:1:waiting_approval",
		]);
		expect((await runRow(db, runId)).status).toBe("waiting_approval");
	});

	// The wait is clamped whatever the worker sends: a missing or absurd reset time must neither
	// park a step for good nor make it spin.
	it.each([
		["an unparseable reset time", "not a date", 30 * 60],
		["a reset time in the year 9999", "9999-12-31T23:59:59.000Z", 7 * 24 * 3600],
	])("waits a sane time for %s", async (_name, resumeAt, expectedSeconds) => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		await engine.workers.finishJob(
			{ stepRunId: job.stepRunId, workerId },
			{
				status: "paused",
				resumeAt,
				reason: "limit",
			},
		);
		const [, next] = await steps(db, runId);
		const queued = await agentJob(db, next?.id as string);
		const waited = ((queued?.start_after.getTime() ?? 0) - Date.now()) / 1000;
		expect(waited).toBeGreaterThan(expectedSeconds - 120);
		expect(waited).toBeLessThan(expectedSeconds + 120);
	});

	it("ends a cancelling run instead of requeueing", async () => {
		const { runId, holder } = await heldStep();
		await engine.runs.cancel(runId, "stop", operator);
		await engine.workers.finishJob(holder, { status: "paused", reason: "limit" });
		expect((await runRow(db, runId)).status).toBe("cancelled");
		expect((await steps(db, runId)).map((s) => s.status)).toEqual(["cancelled"]);
	});
});

describe("tool approvals", () => {
	const request = {
		tool: "WebFetch",
		summary: "fetch https://example.com",
		risk: "medium" as const,
	};

	it("creates a pending sensitive_permission approval tied to the run and audited", async () => {
		const { runId, holder } = await heldStep();
		const status = await engine.approvals.requestTool(holder, request);
		expect(status).toMatchObject({ status: "pending", decisionReason: null });

		const { rows } = await db.query("select * from approval where id = $1", [status.approvalId]);
		expect(rows[0]).toMatchObject({
			kind: "sensitive_permission",
			run_id: runId,
			step_run_id: null,
			status: "pending",
		});
		const { rows: audits } = await db.query(
			"select actor_type from audit_event where subject_id = $1 and action = 'approval.requested'",
			[status.approvalId],
		);
		expect(audits).toEqual([{ actor_type: "worker" }]);
		expect(await eventTypes(db, runId)).toContain("approval.requested");
	});

	it("shows the operator's decision to the requesting step, and the step keeps running", async () => {
		const { runId, holder } = await heldStep();
		const { approvalId } = await engine.approvals.requestTool(holder, request);
		await engine.approvals.decide(approvalId, { decision: "approved", reason: "fine" }, operator);
		expect(await engine.approvals.getTool(holder, approvalId)).toEqual({
			approvalId,
			status: "approved",
			decisionReason: "fine",
		});
		expect((await currentStep(db, runId)).status).toBe("running");
	});

	it("refuses a worker that does not hold the lease, and approvals from other steps", async () => {
		const { workerId } = await enrolWorker();
		const other = await enrolWorker("other");
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		await expect(
			engine.approvals.requestTool({ stepRunId: job.stepRunId, workerId: other.workerId }, request),
		).rejects.toBeInstanceOf(LeaseLostError);

		const run2 = await queuedRun();
		const job2 = await leaseFor(workerId, run2.runId);
		const { approvalId } = await engine.approvals.requestTool(
			{ stepRunId: job2.stepRunId, workerId },
			request,
		);
		await expect(
			engine.approvals.getTool({ stepRunId: job.stepRunId, workerId }, approvalId),
		).rejects.toThrow(/no approval/);
	});

	it("cancels the pending request when the step ends", async () => {
		const { holder } = await heldStep();
		const { approvalId } = await engine.approvals.requestTool(holder, request);
		await engine.workers.finishJob(holder, {
			status: "completed",
			outcome: "done",
			artefacts: [],
		});
		const { rows } = await db.query("select status from approval where id = $1", [approvalId]);
		expect(rows[0]).toMatchObject({ status: "cancelled" });
	});

	it("reports an unanswered request as expired once its time is up", async () => {
		const { holder } = await heldStep();
		const { approvalId } = await engine.approvals.requestTool(holder, request);
		await db.query("update approval set expires_at = now() - interval '1 second' where id = $1", [
			approvalId,
		]);
		expect((await engine.approvals.getTool(holder, approvalId)).status).toBe("expired");
	});
});
