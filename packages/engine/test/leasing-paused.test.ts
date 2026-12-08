// Usage records, paused jobs and tool approvals on leased jobs (issue #10 and later).
import { describe, expect, it } from "vitest";
import { LeaseLostError } from "../src/index.ts";
import { agentJob } from "./agent-job.ts";
import { eventTypes } from "./event-types.ts";
import { operator } from "./helpers.ts";
import {
	clock,
	db,
	engine,
	enrolWorker,
	heldStep,
	leaseFor,
	queuedRun,
	useLeaseEngine,
} from "./lease-fixture.ts";
import { runRow } from "./run-row.ts";
import { currentStep, steps } from "./step-queries.ts";
import { usageReport } from "./usage-report.ts";

useLeaseEngine();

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

		const resumeAt = new Date(clock.ms + 2 * 3600_000).toISOString();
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
				resumeAt: new Date(clock.ms - 3600_000).toISOString(),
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
				resumeAt: new Date(clock.ms + 3600_000).toISOString(),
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
		await db.query("update approval set expires_at = now() - interval '1 day' where id = $1", [
			approvalId,
		]);
		expect((await engine.approvals.getTool(holder, approvalId)).status).toBe("expired");
	});
});
