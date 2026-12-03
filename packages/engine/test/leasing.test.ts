// Worker enrolment and job leasing (issue #10): the pull protocol's guarantees at engine level.
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Actor, LeaseLostError, WorkflowEngine } from "../src/index.ts";
import {
	appRoleUrl,
	currentStep,
	draftReviewDefinition,
	eventTypes,
	operator,
	ownerClient,
	runRow,
	steps,
	uniqueKey,
	waitFor,
} from "./helpers.ts";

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
	const { code } = await engine.createEnrolmentCode(operator);
	return engine.enrolWorker({
		code,
		name,
		capabilities: { runtimeProfiles: [], tools: [] },
	});
}

/** A run parked on its first agent step, queued for a worker. */
async function queuedRun() {
	const key = uniqueKey("lease");
	await engine.registerDefinition(draftReviewDefinition(key), operator);
	const { runId } = await engine.startRun({ definitionKey: key }, operator);
	return { runId, key };
}

/** Leases jobs until it gets one for this run; the queue is shared with other test files. */
async function leaseFor(workerId: string, runId: string) {
	return waitFor(async () => {
		const job = await engine.leaseJob(workerId);
		return job?.runId === runId ? job : undefined;
	});
}

const asWorker = (workerId: string): Actor => ({ type: "worker", id: workerId });

describe("enrolment", () => {
	it("exchanges a one-time code for a token, once", async () => {
		const { code } = await engine.createEnrolmentCode(operator);
		const request = { code, name: "wsl", capabilities: { runtimeProfiles: [], tools: [] } };
		const { workerId, token } = await engine.enrolWorker(request);
		expect(await engine.authenticateWorker(token)).toEqual({ workerId });
		await expect(engine.enrolWorker(request)).rejects.toThrow(/invalid, used or expired/);
	});

	it("stores only hashes of the code and the token", async () => {
		const { code } = await engine.createEnrolmentCode(operator);
		const { token } = await engine.enrolWorker({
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
		const { code } = await engine.createEnrolmentCode(operator, 60);
		clockMs += 61_000;
		await expect(
			engine.enrolWorker({ code, name: "late", capabilities: { runtimeProfiles: [], tools: [] } }),
		).rejects.toThrow(/invalid, used or expired/);
	});

	it("lets only the operator create codes and revoke workers", async () => {
		await expect(engine.createEnrolmentCode(asWorker("x"))).rejects.toThrow(/cannot create/);
		const { workerId } = await enrolWorker();
		await expect(engine.revokeWorker(workerId, asWorker(workerId))).rejects.toThrow(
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
			const other = await engine.leaseJob(b.workerId);
			expect(other?.stepRunId).not.toBe(job.stepRunId);
		}
	});

	it("extends the lease on heartbeat and refuses another worker's heartbeat", async () => {
		const a = await enrolWorker("a");
		const b = await enrolWorker("b");
		const { runId } = await queuedRun();
		const job = await leaseFor(a.workerId, runId);

		clockMs += 20_000;
		const beat = await engine.heartbeat(job.stepRunId, a.workerId);
		expect(new Date(beat.leaseExpiresAt).getTime()).toBe(clockMs + LEASE_SECONDS * 1000);
		expect(beat.cancelRequested).toBe(false);
		await expect(engine.heartbeat(job.stepRunId, b.workerId)).rejects.toBeInstanceOf(
			LeaseLostError,
		);
	});

	it("appends worker events to the run log", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		await engine.recordWorkerEvents(job.stepRunId, workerId, [
			{ kind: "agent_message", data: { text: "hello" } },
			{ kind: "usage", data: { inputTokens: 5 } },
		]);
		const types = await eventTypes(db, runId);
		expect(types).toContain("worker.agent_message");
		expect(types).toContain("worker.usage");
		await expect(
			engine.recordWorkerEvents(job.stepRunId, "00000000-0000-4000-8000-000000000000", [
				{ kind: "note", data: {} },
			]),
		).rejects.toBeInstanceOf(LeaseLostError);
	});

	it("advances the run when the worker completes the step", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		const result = await engine.finishJob(job.stepRunId, workerId, {
			status: "completed",
			outcome: "done",
		});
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
		expect(await engine.expireLeases()).toBeGreaterThanOrEqual(1);

		const [one, two] = await steps(db, runId);
		expect(one?.status).toBe("failed");
		expect(two).toMatchObject({ attempt: 2, status: "queued" });
		expect(await eventTypes(db, runId)).toContain("step.lease_expired");

		// The old holder lost its lease; its late report must change nothing.
		await expect(
			engine.finishJob(first.stepRunId, workerId, { status: "completed", outcome: "done" }),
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
		await engine.expireLeases();
		await leaseFor(workerId, runId);
		clockMs += LEASE_SECONDS * 1000 + 1;
		await engine.expireLeases();

		expect(await runRow(db, runId)).toMatchObject({ status: "failed" });
		expect((await currentStep(db, runId)).status).toBe("failed");
	});

	it("keeps a lease that heartbeated in time", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);
		clockMs += LEASE_SECONDS * 1000 - 1000;
		await engine.heartbeat(job.stepRunId, workerId);
		clockMs += LEASE_SECONDS * 1000 - 1000;
		await engine.expireLeases();
		expect((await currentStep(db, runId)).status).toBe("running");
	});
});

describe("revocation", () => {
	it("rejects the token and requeues the worker's step", async () => {
		const { workerId, token } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);

		await engine.revokeWorker(workerId, operator);

		expect(await engine.authenticateWorker(token)).toBeNull();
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
		await engine.revokeWorker(workerId, operator);
		await engine.revokeWorker(workerId, operator);
		await expect(
			engine.revokeWorker("00000000-0000-4000-8000-000000000000", operator),
		).rejects.toThrow(/no worker/);
	});
});

describe("cancel", () => {
	it("tells the worker through the heartbeat and ends on acknowledgement", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		const job = await leaseFor(workerId, runId);

		await engine.cancelRun(runId, "operator asked", operator);
		expect((await runRow(db, runId)).status).toBe("cancelling");
		expect((await engine.heartbeat(job.stepRunId, workerId)).cancelRequested).toBe(true);

		await engine.finishJob(job.stepRunId, workerId, { status: "cancelled" });
		expect((await runRow(db, runId)).status).toBe("cancelled");
	});

	it("drops a queued job whose run was cancelled before any worker took it", async () => {
		const { workerId } = await enrolWorker();
		const { runId } = await queuedRun();
		await engine.cancelRun(runId, "never mind", operator);
		// Cancelling withdraws the job; a worker polling now must not receive this run.
		const got = await engine.leaseJob(workerId);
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
				engine.expireLeases(),
				engine.finishJob(job.stepRunId, workerId, { status: "completed", outcome: "done" }),
				engine.cancelRun(runId, "race", operator),
				engine.revokeWorker(workerId, operator),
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
