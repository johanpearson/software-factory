import { describe, expect, it } from "vitest";
import { uniqueKey } from "./draft-review.ts";
import { eventTypes } from "./event-types.ts";
import { operator } from "./helpers.ts";
import {
	clock,
	db,
	engine,
	enrolWorker,
	LEASE_SECONDS,
	leaseFor,
	useLeaseEngine,
} from "./lease-fixture.ts";
import { parallelDefinition } from "./parallel-fixture.ts";
import { runRow } from "./run-row.ts";
import { steps } from "./step-queries.ts";

useLeaseEngine();

async function parallelRun(retryMax = 1) {
	const key = uniqueKey("parallel");
	await engine.runs.registerDefinition(parallelDefinition(key, retryMax), operator);
	const { runId } = await engine.runs.start({ definitionKey: key }, operator);
	return runId;
}

// Steps entered in one transaction share a creation time, so compare them in a fixed order.
const statuses = async (runId: string) =>
	(await steps(db, runId)).map((s) => `${s.step_key}#${s.attempt}:${s.status}`).sort();

async function finish(
	workerId: string,
	stepRunId: string,
	status: "completed" | "failed" = "completed",
) {
	return engine.workers.finishJob(
		{ stepRunId, workerId },
		status === "completed"
			? { status, outcome: "done", artefacts: [] }
			: { status, error: "boom", retryable: false },
	);
}

describe("a parallel step", () => {
	it("runs its branches one at a time and continues once every branch has succeeded", async () => {
		const { workerId } = await enrolWorker();
		const runId = await parallelRun();
		expect(await statuses(runId)).toEqual(["fan#1:running", "prd#1:queued"]);

		// The second branch has no step run, so there is nothing else to lease for this run.
		const prd = await leaseFor(workerId, runId);
		expect(prd.stepKey).toBe("prd");
		expect(await statuses(runId)).toEqual(["fan#1:running", "prd#1:running"]);

		await finish(workerId, prd.stepRunId);
		expect(await statuses(runId)).toEqual([
			"fan#1:running",
			"personas#1:queued",
			"prd#1:succeeded",
		]);
		expect(await runRow(db, runId)).toMatchObject({ status: "running", current_step_key: "fan" });

		const personas = await leaseFor(workerId, runId);
		await finish(workerId, personas.stepRunId);
		expect(await statuses(runId)).toEqual([
			"fan#1:succeeded",
			"personas#1:succeeded",
			"prd#1:succeeded",
			"review#1:waiting_approval",
		]);
		expect(await runRow(db, runId)).toMatchObject({
			status: "waiting_approval",
			current_step_key: "review",
		});
	});

	it("fails the step and the run when a branch fails with no retries left", async () => {
		const { workerId } = await enrolWorker();
		const runId = await parallelRun();
		const prd = await leaseFor(workerId, runId);
		await engine.workers.finishJob(
			{ stepRunId: prd.stepRunId, workerId },
			{ status: "failed", error: "boom", retryable: false },
		);
		expect(await statuses(runId)).toEqual(["fan#1:failed", "prd#1:failed"]);
		expect(await runRow(db, runId)).toMatchObject({ status: "failed" });
	});

	it("retries only the branch whose lease expired", async () => {
		const { workerId } = await enrolWorker();
		const runId = await parallelRun();
		const first = await leaseFor(workerId, runId);
		await finish(workerId, first.stepRunId);
		const second = await leaseFor(workerId, runId);
		expect(second.stepKey).toBe("personas");

		clock.ms += LEASE_SECONDS * 1000 + 1;
		await engine.workers.expireLeases();

		expect(await statuses(runId)).toEqual([
			"fan#1:running",
			"personas#1:failed",
			"personas#2:queued",
			"prd#1:succeeded",
		]);
		expect(await eventTypes(db, runId)).toContain("step.lease_expired");
	});

	it("cancels a branch waiting for a worker, and the parallel step, with the run", async () => {
		const runId = await parallelRun();
		await engine.runs.cancel(runId, "stop", operator);
		expect(await statuses(runId)).toEqual(["fan#1:cancelled", "prd#1:cancelled"]);
		expect(await runRow(db, runId)).toMatchObject({ status: "cancelled" });
	});

	it("waits for the worker to acknowledge when it holds a branch, then cancels everything", async () => {
		const { workerId } = await enrolWorker();
		const runId = await parallelRun();
		const prd = await leaseFor(workerId, runId);
		await engine.runs.cancel(runId, "stop", operator);
		expect(await runRow(db, runId)).toMatchObject({ status: "cancelling" });

		await engine.workers.finishJob({ stepRunId: prd.stepRunId, workerId }, { status: "cancelled" });
		expect(await statuses(runId)).toEqual(["fan#1:cancelled", "prd#1:cancelled"]);
		expect(await runRow(db, runId)).toMatchObject({ status: "cancelled" });
	});

	it("runs every branch again after a change request, each with the operator's reason", async () => {
		const { workerId } = await enrolWorker();
		const runId = await parallelRun();
		for (const _ of ["prd", "personas"]) {
			const job = await leaseFor(workerId, runId);
			expect(job.runContext).not.toHaveProperty("revision");
			await finish(workerId, job.stepRunId);
		}
		const [gate] = (await engine.approvals.list({ status: "pending" })).filter(
			(a) => a.runId === runId,
		);
		if (!gate) throw new Error("no gate");
		await engine.approvals.decide(
			gate.id,
			{ decision: "changes_requested", reason: "Sharper" },
			operator,
		);

		// The second visit does not count the first visit's successes, so both branches run again.
		for (const stepKey of ["prd", "personas"]) {
			const job = await leaseFor(workerId, runId);
			expect(job.stepKey).toBe(stepKey);
			expect(job.runContext).toMatchObject({ revision: { reason: "Sharper" } });
			await finish(workerId, job.stepRunId);
		}
		expect(await runRow(db, runId)).toMatchObject({
			status: "waiting_approval",
			current_step_key: "review",
		});
	});

	it("shows the branches on the run detail", async () => {
		const runId = await parallelRun();
		const detail = await engine.runs.get(runId);
		expect(Object.fromEntries(detail.steps.map((s) => [s.stepKey, s.branchOf]))).toEqual({
			fan: null,
			prd: "fan",
		});
	});
});
