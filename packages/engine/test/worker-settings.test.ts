// Worker concurrency and quiet hours (#55): the engine hands out no job past the limit or inside
// the window.
import type { WorkerSettings } from "@factory/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ForbiddenError } from "../src/index.ts";
import { operator, worker } from "./helpers.ts";
import { clock, db, engine, enrolWorker, queuedRun, useLeaseEngine } from "./lease-fixture.ts";

useLeaseEngine();

const settings = (over: Partial<WorkerSettings> = {}) =>
	({ concurrency: 1, quietHours: null, ...over }) as WorkerSettings;

/** The queue is shared with other files: take every waiting job, then end every live lease. */
async function emptySlots(workerId: string) {
	while (await engine.workers.leaseJob(workerId)) {}
	await db.query(
		"update job_lease set ended_at = now(), end_reason = 'expired' where ended_at is null",
	);
}

let workerId: string;

beforeEach(async () => {
	({ workerId } = await enrolWorker("limits"));
	await emptySlots(workerId);
});

afterEach(async () => {
	// Back to the lifted limit the other files rely on (global-setup.ts).
	await db.query(
		"update worker_settings set concurrency = 1000, quiet_start = null, quiet_end = null, quiet_time_zone = null",
	);
});

/** Leases until the run's job turns up, or gives up after a short while and returns null. */
async function tryLease(runId: string) {
	for (let i = 0; i < 20; i++) {
		const job = await engine.workers.leaseJob(workerId);
		if (job?.runId === runId) return job;
		await new Promise((r) => setTimeout(r, 100));
	}
	return null;
}

describe("concurrency", () => {
	it("hands out no second job while one holds the only slot", async () => {
		await engine.settings.updateWorker(settings({ concurrency: 1 }), operator);
		const first = await queuedRun();
		const second = await queuedRun();
		const held = await tryLease(first.runId);
		expect(held).not.toBeNull();

		expect(await engine.workers.leaseJob(workerId)).toBeNull();

		if (!held) return;
		await engine.workers.finishJob(
			{ stepRunId: held.stepRunId, workerId },
			{ status: "failed", error: "test", retryable: false },
		);
		expect(await tryLease(second.runId)).not.toBeNull();
	});

	it("gives two slots to two jobs and no more", async () => {
		await engine.settings.updateWorker(settings({ concurrency: 2 }), operator);
		const runs = [await queuedRun(), await queuedRun(), await queuedRun()];
		expect(await tryLease(runs[0]?.runId ?? "")).not.toBeNull();
		expect(await tryLease(runs[1]?.runId ?? "")).not.toBeNull();
		expect(await engine.workers.leaseJob(workerId)).toBeNull();
	});

	it("lets only one of two simultaneous requests take the last slot", async () => {
		await engine.settings.updateWorker(settings({ concurrency: 1 }), operator);
		await queuedRun();
		await queuedRun();
		// Wait until both jobs are in the queue, then race two requests for them.
		await new Promise((r) => setTimeout(r, 300));
		const leased = await Promise.all([
			engine.workers.leaseJob(workerId),
			engine.workers.leaseJob(workerId),
		]);
		expect(leased.filter(Boolean)).toHaveLength(1);
	});
});

describe("quiet hours", () => {
	const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

	it("hands out no job inside the window and resumes after it", async () => {
		const quietHours = { start: hhmm(clock.ms), end: hhmm(clock.ms + 3600_000), timeZone: "UTC" };
		await engine.settings.updateWorker(
			settings({ quietHours: quietHours as WorkerSettings["quietHours"] }),
			operator,
		);
		const { runId } = await queuedRun();
		expect(await tryLease(runId)).toBeNull();

		const saved = clock.ms;
		clock.ms += 3600_000 + 60_000;
		try {
			expect(await tryLease(runId)).not.toBeNull();
		} finally {
			clock.ms = saved;
		}
	});
});

describe("updating settings", () => {
	it("stores the settings and audits the change", async () => {
		const quietHours = { start: "22:00", end: "07:00", timeZone: "Europe/Stockholm" };
		const wanted = settings({
			concurrency: 2,
			quietHours: quietHours as WorkerSettings["quietHours"],
		});
		expect(await engine.settings.updateWorker(wanted, operator)).toEqual(wanted);
		expect(await engine.settings.worker()).toEqual(wanted);
		const { rows } = await db.query(
			"select data from audit_event where action = 'worker_settings.updated' order by occurred_at desc limit 1",
		);
		expect(rows[0]?.data).toEqual(wanted);
	});

	it("refuses a worker", async () => {
		await expect(engine.settings.updateWorker(settings(), worker)).rejects.toBeInstanceOf(
			ForbiddenError,
		);
	});
});
