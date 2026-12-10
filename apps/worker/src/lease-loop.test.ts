import type { JobLease, LeaseResponse } from "@factory/contracts";
import { createLogger, Redactor } from "@factory/secrets";
import { describe, expect, it } from "vitest";
import { ApiError } from "./api-client.ts";
import { leaseLoops } from "./lease-loop.ts";
import { lease } from "./runtime/run-job-lease.ts";

const log = createLogger({ name: "test", redactor: new Redactor(), level: "silent" });

/** An API that hands out the given jobs in order, then no more. */
function queueOf(jobs: JobLease[]) {
	const waiting = [...jobs];
	return {
		lease: async (): Promise<LeaseResponse> => {
			await new Promise((r) => setTimeout(r, 1));
			return { job: waiting.shift() ?? null };
		},
	};
}

const job = (n: number) =>
	lease({}, { stepRunId: `00000000-0000-4000-8000-00000000000${n}`, runId: `run-${n}` });

describe("leaseLoops", () => {
	it("runs a job in each slot at the same time", async () => {
		const stop = new AbortController();
		let running = 0;
		let most = 0;
		const runJob = async () => {
			running++;
			most = Math.max(most, running);
			await new Promise((r) => setTimeout(r, 30));
			running--;
			if (most === 2) stop.abort();
		};
		await leaseLoops({ api: queueOf([job(1), job(2)]), runJob, stop, log, slots: 2 });
		expect(most).toBe(2);
	});

	it("runs one job at a time with one slot", async () => {
		const stop = new AbortController();
		const done: string[] = [];
		let running = 0;
		let most = 0;
		const runJob = async (j: JobLease) => {
			running++;
			most = Math.max(most, running);
			await new Promise((r) => setTimeout(r, 10));
			running--;
			done.push(j.runId);
			if (done.length === 2) stop.abort();
		};
		await leaseLoops({ api: queueOf([job(1), job(2)]), runJob, stop, log, slots: 1 });
		expect({ most, done }).toEqual({ most: 1, done: ["run-1", "run-2"] });
	});

	it("stops every slot when the API rejects the token", async () => {
		const stop = new AbortController();
		const api = {
			lease: async (): Promise<LeaseResponse> => {
				throw new ApiError({ status: 401, message: "unauthorised" });
			},
		};
		await expect(leaseLoops({ api, runJob: async () => {}, stop, log, slots: 2 })).rejects.toThrow(
			/enrol again/,
		);
		expect(stop.signal.aborted).toBe(true);
	});
});
