// What the engine refuses, and what it reports back, when a caller names something that is not
// there or no longer holds. Found as uncovered paths when engine.ts was split (#136).
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LeaseLostError, NotFoundError, WorkflowEngine } from "../src/index.ts";
import { draftReviewDefinition, uniqueKey } from "./draft-review.ts";
import { appRoleUrl, operator } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { steps } from "./step-queries.ts";
import { waitFor } from "./wait-for.ts";

const MISSING = "00000000-0000-4000-8000-000000000000";

let db: pg.Client;
let engine: WorkflowEngine;

beforeAll(async () => {
	db = await ownerClient();
	engine = new WorkflowEngine({
		connectionString: appRoleUrl(),
		pollingIntervalSeconds: 0.5,
		leaseSweepSeconds: 0,
	});
	await engine.start();
});

afterAll(async () => {
	await engine?.stop();
	await db?.end();
});

async function enrolWorker(name: string) {
	const { code } = await engine.workers.createEnrolmentCode(operator);
	return engine.workers.enrol({ code, name, capabilities: { runtimeProfiles: [], tools: [] } });
}

describe("things that do not exist", () => {
	it.each([
		["a definition", () => engine.runs.start({ definitionKey: "no.such.definition" }, operator)],
		["a step run", () => engine.runs.completeStep(MISSING, { outcome: "done" }, operator)],
		[
			"an approval",
			() => engine.approvals.decide(MISSING, { decision: "approved", reason: "ok" }, operator),
		],
		["an artefact", () => engine.runs.getArtefact(MISSING)],
	])("%s is reported as not found", async (_name, call) => {
		await expect(call()).rejects.toBeInstanceOf(NotFoundError);
	});

	it("refuses a version that was never registered, even when others exist", async () => {
		const key = uniqueKey("versions");
		await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
		await expect(engine.runs.start({ definitionKey: key, version: 2 }, operator)).rejects.toThrow(
			`no definition ${key}@2`,
		);
	});
});

describe("listing workers", () => {
	it("shows an enrolled worker and never its token", async () => {
		const { workerId, token } = await enrolWorker("listed");
		const workers = await engine.workers.list();
		const listed = workers.find((w) => w.id === workerId);
		expect(listed?.name).toBe("listed");
		expect(JSON.stringify(workers)).not.toContain(token);
	});
});

describe("a heartbeat for a step that is no longer running", () => {
	it("ends the lease and tells the worker it lost it", async () => {
		const { workerId } = await enrolWorker("stale");
		const key = uniqueKey("stale-beat");
		await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
		const { runId } = await engine.runs.start({ definitionKey: key }, operator);
		const job = await waitFor(async () => {
			const leased = await engine.workers.leaseJob(workerId);
			return leased?.runId === runId ? leased : undefined;
		});
		// The step fails while the worker still holds its lease, as a deadline would make it.
		await engine.runs.failStep(job.stepRunId, { error: "deadline" }, operator);

		await expect(
			engine.workers.heartbeat({ stepRunId: job.stepRunId, workerId }),
		).rejects.toBeInstanceOf(LeaseLostError);

		const { rows } = await db.query("select end_reason from job_lease where step_run_id = $1", [
			job.stepRunId,
		]);
		expect(rows).toEqual([{ end_reason: "expired" }]);
		expect((await steps(db, runId))[0]?.status).toBe("failed");
	});
});
