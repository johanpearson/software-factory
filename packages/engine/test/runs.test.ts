import { RunDetail, RunSummary } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotFoundError, type WorkflowEngine } from "../src/index.ts";
import {
	currentStep,
	draftReviewDefinition,
	operator,
	ownerClient,
	startEngine,
	uniqueKey,
} from "./helpers.ts";

let engine: WorkflowEngine;
let owner: pg.Client;

beforeAll(async () => {
	engine = await startEngine();
	owner = await ownerClient();
});

afterAll(async () => {
	await engine?.stop();
	await owner?.end();
});

const sha = "a".repeat(40);

describe("run read models", () => {
	it("lists runs newest first and filters by status", async () => {
		const key = uniqueKey("list");
		await engine.registerDefinition(draftReviewDefinition(key), operator);
		const { runId } = await engine.startRun({ definitionKey: key }, operator);

		const runs = (await engine.listRuns({ limit: 200 })).map((r) => RunSummary.parse(r));
		const mine = runs.find((r) => r.id === runId);
		expect(mine).toMatchObject({
			definitionKey: key,
			definitionVersion: 1,
			currentStepKey: "draft",
		});

		const filtered = await engine.listRuns({ status: "succeeded", limit: 200 });
		expect(filtered.find((r) => r.id === runId)).toBeUndefined();
	});

	it("returns steps, events and the artefacts bound through an approval", async () => {
		const key = uniqueKey("detail");
		await engine.registerDefinition(draftReviewDefinition(key), operator);
		const { runId } = await engine.startRun({ definitionKey: key }, operator);
		const first = await currentStep(owner, runId);
		await engine.createApproval(
			{
				kind: "stage_gate",
				risk: "low",
				requestedAction: "Approve the brief",
				reason: "Draft is ready",
				riskNotes: [],
				runId,
				artefacts: [
					{
						type: "brief",
						repo: `repo-${key}`,
						path: "brief.md",
						commitSha: sha,
						contentHash: "sha256:1",
					},
				],
			},
			operator,
		);

		const detail = RunDetail.parse(await engine.getRun(runId));
		expect(detail.run.id).toBe(runId);
		expect(detail.steps.map((s) => s.stepKey)).toEqual(["draft"]);
		expect(detail.steps[0]?.id).toBe(first.id);
		expect(detail.events.map((e) => e.type)).toContain("approval.requested");
		expect(detail.events.map((e) => e.id)).toEqual([...detail.events.map((e) => e.id)].sort());
		expect(detail.artefacts).toEqual([
			expect.objectContaining({ repo: `repo-${key}`, path: "brief.md", commitSha: sha }),
		]);
	});

	it("throws NotFoundError for an unknown run", async () => {
		await expect(engine.getRun("00000000-0000-4000-8000-000000000000")).rejects.toBeInstanceOf(
			NotFoundError,
		);
	});
});
