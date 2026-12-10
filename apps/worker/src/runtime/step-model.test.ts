// A workflow step may override its role's model (#202); the session must run on the override.
import { describe, expect, it } from "vitest";
import { runJob } from "./run-job.ts";
import { authorTools, harness, init, msg, result } from "./run-job-harness.ts";
import { lease } from "./run-job-lease.ts";

/** Runs one job and returns the model its session was started with. */
async function sessionModel(step: object): Promise<string | undefined> {
	const h = harness();
	let model: string | undefined;
	h.deps.startSession = ({ options }) => {
		model = options.model;
		return (async function* () {
			yield msg(init(authorTools));
			yield msg(result());
		})();
	};
	await runJob(lease(step), h.deps);
	expect(h.completed.map((r) => r.status)).toEqual(["completed"]);
	return model;
}

describe("the session's model", () => {
	it.each([
		{ step: {}, model: "sonnet", why: "is the role's default without an override" },
		{ step: { model: "opus" }, model: "opus", why: "is the step's override when it sets one" },
	])("$why", async ({ step, model }) => {
		expect(await sessionModel(step)).toBe(model);
	});
});
