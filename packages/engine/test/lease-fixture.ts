// Shared setup for the leasing tests (issue #10): an engine on a clock the tests move instead of
// sleeping, and helpers to enrol a worker and get a job leased.
import type pg from "pg";
import { afterAll, beforeAll } from "vitest";
import { WorkflowEngine } from "../src/index.ts";
import { draftReviewDefinition, uniqueKey } from "./draft-review.ts";
import { appRoleUrl, operator } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { waitFor } from "./wait-for.ts";

// Live bindings: they are set in the hook below, before any test body reads them.
export let db: pg.Client;
export let engine: WorkflowEngine;
/** Moved by tests instead of sleeping; the engine reads it for every lease decision. */
export const clock = { ms: Date.now() };
export const LEASE_SECONDS = 30;

/** Registers the setup and teardown hooks of the calling test file. */
export function useLeaseEngine(): void {
	beforeAll(async () => {
		db = await ownerClient();
		engine = new WorkflowEngine({
			connectionString: appRoleUrl(),
			pollingIntervalSeconds: 0.5,
			leaseSeconds: LEASE_SECONDS,
			leaseSweepSeconds: 0, // tests sweep explicitly
			now: () => new Date(clock.ms),
		});
		await engine.start();
	});

	afterAll(async () => {
		await engine?.stop();
		await db?.end();
	});
}

export async function enrolWorker(name = "wsl") {
	const { code } = await engine.workers.createEnrolmentCode(operator);
	return engine.workers.enrol({
		code,
		name,
		capabilities: { runtimeProfiles: [], tools: [] },
	});
}

/** A run parked on its first agent step, queued for a worker. */
export async function queuedRun() {
	const key = uniqueKey("lease");
	await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
	const { runId } = await engine.runs.start({ definitionKey: key }, operator);
	return { runId, key };
}

/** Leases jobs until it gets one for this run; the queue is shared with other test files. */
export async function leaseFor(workerId: string, runId: string) {
	return waitFor(async () => {
		const job = await engine.workers.leaseJob(workerId);
		return job?.runId === runId ? job : undefined;
	});
}

/** A worker holding the lease on a fresh run's first step. */
export async function heldStep() {
	const { workerId } = await enrolWorker();
	const { runId } = await queuedRun();
	const job = await leaseFor(workerId, runId);
	return { runId, job, workerId, holder: { stepRunId: job.stepRunId, workerId } };
}
