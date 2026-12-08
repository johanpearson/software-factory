import { Overview, UsageSummary } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkflowEngine } from "../src/index.ts";
import {
	appRoleUrl,
	currentStep,
	decideCurrent,
	draftReviewDefinition,
	operator,
	ownerClient,
	uniqueKey,
	waitFor,
	worker,
} from "./helpers.ts";

let engine: WorkflowEngine;
let db: pg.Client;
let clockMs = Date.now();

beforeAll(async () => {
	db = await ownerClient();
	engine = new WorkflowEngine({
		connectionString: appRoleUrl(),
		pollingIntervalSeconds: 0.5,
		leaseSweepSeconds: 0,
		now: () => new Date(clockMs),
	});
	await engine.start();
});

afterAll(async () => {
	await engine?.stop();
	await db?.end();
});

async function startRun(name: string) {
	const key = uniqueKey(name);
	await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
	const { runId } = await engine.runs.start({ definitionKey: key }, operator);
	return { runId, key };
}

async function enrol(name: string) {
	const { code } = await engine.workers.createEnrolmentCode(operator);
	return engine.workers.enrol({ code, name, capabilities: { runtimeProfiles: [], tools: [] } });
}

/** Leases until it gets this run's job; the queue is shared with other test files. */
async function lease(workerId: string, runId: string) {
	return waitFor(async () => {
		const job = await engine.workers.leaseJob(workerId);
		return job?.runId === runId ? job : undefined;
	});
}

const usage = (over: Record<string, unknown> = {}) => ({
	kind: "usage" as const,
	data: {
		billingType: "subscription" as const,
		provider: "anthropic",
		runtimeProfile: "claude-code/subscription",
		role: "product_manager",
		model: "claude-haiku",
		inputTokens: 100,
		outputTokens: 50,
		cacheReadTokens: 10,
		cacheWriteTokens: 5,
		estimatedCostUsd: 0.25,
		durationMs: 1000,
		success: true,
		...over,
	},
});

describe("usage summary", () => {
	it("groups sessions by role, workflow and model and totals them", async () => {
		const { workerId } = await enrol("usage");
		const { runId, key } = await startRun("usage");
		const job = await lease(workerId, runId);
		// A unique role and model keep this test independent of usage rows from other files.
		const role = `role-${key}`;
		const model = `model-${key}`;
		await engine.workers.recordEvents({ stepRunId: job.stepRunId, workerId }, [
			usage({ role, model }),
			usage({ role, model, inputTokens: 300, estimatedCostUsd: 0.75, success: false }),
		]);

		// The engine clock is frozen at test start, but rows are stamped with the database clock, so
		// ask for an explicit range that includes them.
		const to = new Date(Date.now() + 3600_000).toISOString();
		const summary = UsageSummary.parse(await engine.usage.summary({ to }));
		const byRole = summary.byRole.find((r) => r.key === role);
		expect(byRole).toMatchObject({
			sessions: 2,
			failures: 1,
			inputTokens: 400,
			outputTokens: 100,
			cacheReadTokens: 20,
			cacheWriteTokens: 10,
			notionalCostUsd: 1,
			billedCostUsd: null,
		});
		expect(summary.byModel.find((r) => r.key === model)?.sessions).toBe(2);
		expect(summary.byWorkflow.find((r) => r.key === key)?.sessions).toBe(2);
		expect(summary.sessions.filter((s) => s.role === role)).toHaveLength(2);
		expect(summary.totals.sessions).toBeGreaterThanOrEqual(2);
	});

	it("only counts records inside the range", async () => {
		const future = new Date(clockMs + 3600_000).toISOString();
		const later = new Date(clockMs + 7200_000).toISOString();
		const summary = await engine.usage.summary({ from: future, to: later });
		expect(summary.totals.sessions).toBe(0);
		expect(summary.totals.billedCostUsd).toBeNull();
		expect(summary.sessions).toEqual([]);
	});
});

describe("overview", () => {
	it("lists a running step with the worker that holds it", async () => {
		const { workerId } = await enrol("overview-worker");
		const { runId, key } = await startRun("running");
		await lease(workerId, runId);

		const overview = Overview.parse(await engine.usage.overview());
		expect(overview.runningSteps).toContainEqual(
			expect.objectContaining({
				runId,
				workflowKey: key,
				stepKey: "draft",
				attempt: 1,
				workerName: "overview-worker",
			}),
		);
	});

	it("counts pending approvals and does not list a cancelled run as a failure", async () => {
		const before = (await engine.usage.overview()).pendingApprovals;
		await engine.approvals.create(
			{
				kind: "stage_gate",
				risk: "low",
				requestedAction: "Count me",
				reason: "overview test",
				riskNotes: [],
				artefacts: [],
			},
			operator,
		);
		expect((await engine.usage.overview()).pendingApprovals).toBe(before + 1);

		const { runId } = await startRun("failed");
		await engine.runs.cancel(runId, "not a failure", operator);
		const failures = (await engine.usage.overview()).recentFailures;
		expect(failures.find((r) => r.id === runId)).toBeUndefined();
	});

	it("does not list a rejected run as a failure (#111)", async () => {
		const { runId } = await startRun("rejected");
		await engine.runs.completeStep((await currentStep(db, runId)).id, { outcome: "done" }, worker);
		await decideCurrent(engine, db, runId, "rejected");
		expect((await engine.runs.get(runId)).run.status).toBe("rejected");
		const failures = (await engine.usage.overview()).recentFailures;
		expect(failures.find((r) => r.id === runId)).toBeUndefined();
	});

	it("reports when the subscription is waiting out a usage limit", async () => {
		const { workerId } = await enrol("pause");
		const { runId } = await startRun("pause");
		const job = await lease(workerId, runId);
		const resumeAt = new Date(clockMs + 90 * 60_000);
		await engine.workers.finishJob(
			{ stepRunId: job.stepRunId, workerId },
			{
				status: "paused",
				reason: "limit",
				resumeAt: resumeAt.toISOString(),
			},
		);

		const { subscriptionPausedUntil } = await engine.usage.overview();
		expect(subscriptionPausedUntil).not.toBeNull();
		const until = new Date(subscriptionPausedUntil as string).getTime();
		// The overview shows the latest resume time of all paused steps, and other test files
		// leave paused steps behind, so this run's time is a lower bound. The engine rounds the
		// delay up to whole seconds.
		expect(until).toBeGreaterThanOrEqual(resumeAt.getTime() - 2000);

		// The engine clamps a pause to 7 days. Past that, no pause is still waiting.
		clockMs = Date.now() + 8 * 24 * 3600_000;
		expect((await engine.usage.overview()).subscriptionPausedUntil).toBeNull();
	});
});
