// With two slots (#55), two jobs of one run must not work in its worktree at the same time.
import { describe, expect, it } from "vitest";
import { runJob } from "./run-job.ts";
import { authorTools, harness, init, msg, result } from "./run-job-harness.ts";
import { lease } from "./run-job-lease.ts";

/** Counts sessions, and the most open at once; each lasts `ms`. */
function overlapCounter(h: ReturnType<typeof harness>, ms = 20) {
	const seen = { running: 0, most: 0, sessions: 0 };
	h.deps.startSession = () =>
		(async function* () {
			seen.sessions++;
			seen.running++;
			seen.most = Math.max(seen.most, seen.running);
			yield msg(init(authorTools));
			await new Promise((r) => setTimeout(r, ms));
			seen.running--;
			yield msg(result());
		})();
	return seen;
}

const RUN_A = "22222222-2222-4222-8222-222222222222";
const RUN_B = "33333333-3333-4333-8333-333333333333";
const jobOf = (n: number, runId: string) =>
	lease({}, { stepRunId: `11111111-1111-4111-8111-11111111111${n}`, runId });

describe("two jobs at once", () => {
	it.each([
		["take turns when they share a run", RUN_A, 1],
		["run side by side when their runs differ", RUN_B, 2],
	])("%s", async (_name, secondRun, most) => {
		const h = harness();
		const seen = overlapCounter(h);
		await Promise.all([runJob(jobOf(1, RUN_A), h.deps), runJob(jobOf(2, secondRun), h.deps)]);
		expect(seen.most).toBe(most);
		expect(h.completed.map((r) => r.status)).toEqual(["completed", "completed"]);
	});
});

describe("a job cancelled while it waits for its run's turn", () => {
	it("starts no session and reports cancelled", async () => {
		const h = harness();
		const seen = overlapCounter(h, 1300); // outlives one heartbeat, which comes after 1 s
		const waiting = jobOf(2, RUN_A);
		h.deps.api.heartbeat = async (stepRunId) => ({
			leaseExpiresAt: new Date().toISOString(),
			cancelRequested: stepRunId === waiting.stepRunId,
		});
		await Promise.all([
			runJob({ ...jobOf(1, RUN_A), leaseSeconds: 3 }, h.deps),
			runJob({ ...waiting, leaseSeconds: 3 }, h.deps),
		]);
		expect(seen.sessions).toBe(1);
		expect(h.completed.map((r) => r.status).sort()).toEqual(["cancelled", "completed"]);
	});
});
