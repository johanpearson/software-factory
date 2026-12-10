// Asking the API for jobs. The API decides whether a job may start (concurrency and quiet hours,
// #55); the worker only keeps enough requests open to fill the most slots the API can grant.
import { type JobLease, MAX_WORKER_CONCURRENCY } from "@factory/contracts";
import type { Logger } from "@factory/secrets";
import { ApiError, type WorkerApi } from "./api-client.ts";

export interface LeaseLoopDeps {
	api: Pick<WorkerApi, "lease">;
	runJob: (job: JobLease) => Promise<void>;
	stop: AbortController;
	log: Logger;
	/** Lease requests kept open at once. Defaults to the most the settings allow. */
	slots?: number;
	/** How long one lease request waits for a job. */
	waitSeconds?: number;
	/** The longest pause between failed lease requests. */
	maxBackoffMs?: number;
}

/** A revoked token will never recover; the rest is the API being away or restarting. */
function assertRetryable(err: unknown): void {
	if (err instanceof ApiError && err.status === 401) {
		throw new Error("the API rejected the worker token; enrol again");
	}
}

/** One slot: lease, run the job, repeat until stopped. */
async function slotLoop(deps: LeaseLoopDeps, slot: number): Promise<void> {
	const { api, stop, log } = deps;
	const maxBackoffMs = deps.maxBackoffMs ?? 30_000;
	let backoffMs = 1000;
	while (!stop.signal.aborted) {
		try {
			const { job } = await api.lease(deps.waitSeconds ?? 20, stop.signal);
			backoffMs = 1000;
			if (!job) continue;
			log.info(
				{ slot, stepRunId: job.stepRunId, stepKey: job.stepKey, attempt: job.attempt },
				"leased job",
			);
			await deps.runJob(job);
		} catch (err) {
			if (stop.signal.aborted) break;
			assertRetryable(err);
			log.warn({ err, slot, retryInMs: backoffMs }, "lease failed");
			await new Promise((resolve) => setTimeout(resolve, backoffMs));
			backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
		}
	}
}

/**
 * Runs the slots until `stop` aborts. A slot that cannot go on stops the others too, after their
 * current job, and its error is thrown once they have all ended.
 */
export async function leaseLoops(deps: LeaseLoopDeps): Promise<void> {
	const slots = Array.from({ length: deps.slots ?? MAX_WORKER_CONCURRENCY }, (_, slot) =>
		slotLoop(deps, slot).catch((err: unknown) => {
			deps.stop.abort();
			throw err;
		}),
	);
	const ended = await Promise.allSettled(slots);
	const failure = ended.find((e): e is PromiseRejectedResult => e.status === "rejected");
	if (failure) throw failure.reason;
}
