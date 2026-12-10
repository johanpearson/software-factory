// The API routes each agent step when it leases it (#203); the worker runs the lease's model and
// refuses a lease it cannot honour.
import type { Execution, JobLease } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { runJob } from "./run-job.ts";
import { authorTools, harness, init, msg, result } from "./run-job-harness.ts";
import { lease } from "./run-job-lease.ts";

const routed = (model: string): Execution => ({
	runtimeProfile: "claude-code/subscription",
	model,
});

/** Runs one job and returns the model its session started with, if one started. */
async function run(job: JobLease, setup: (h: ReturnType<typeof harness>) => void = () => {}) {
	const h = harness();
	let model: string | undefined;
	h.deps.startSession = ({ options }) => {
		model = options.model;
		return (async function* () {
			yield msg(init(authorTools));
			yield msg(result());
		})();
	};
	setup(h);
	await runJob(job, h.deps);
	return { model, completed: h.completed };
}

describe("the session's model", () => {
	it.each([
		{ why: "is the lease's", step: {}, execution: routed("opus"), model: "opus" },
		{
			why: "ignores the step's own model: the API already chose",
			step: { model: "haiku" },
			execution: routed("opus"),
			model: "opus",
		},
	])("$why", async ({ step, execution, model }) => {
		const ran = await run(lease(step, { execution }));
		expect(ran).toMatchObject({ model, completed: [{ status: "completed" }] });
	});
});

describe("a lease the worker cannot honour", () => {
	it("fails without a retry when the API routed no model", async () => {
		const ran = await run(lease({}, { execution: null }));
		expect(ran.model).toBeUndefined();
		expect(ran.completed).toEqual([
			{
				status: "failed",
				error: expect.stringMatching(/routed no runtime profile/),
				retryable: false,
			},
		]);
	});

	it("fails with a retry when an older API sent no routing at all", async () => {
		const { execution: _, ...fromOldApi } = lease();
		const ran = await run(fromOldApi);
		expect(ran.model).toBeUndefined();
		expect(ran.completed).toEqual([
			{ status: "failed", error: expect.stringMatching(/restart the API/), retryable: true },
		]);
	});

	it("fails without a retry when the profile is not this worker's runtime", async () => {
		const ran = await run(lease(), (h) => {
			h.deps.runtime = { ...h.deps.runtime, profile: "other/runtime" as never };
		});
		expect(ran.model).toBeUndefined();
		expect(ran.completed).toEqual([
			{
				status: "failed",
				error: expect.stringMatching(/not claude-code\/subscription/),
				retryable: false,
			},
		]);
	});
});
