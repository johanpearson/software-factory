import { RunDetail, RunSummary } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenError, NotFoundError, RunStateError, type WorkflowEngine } from "../src/index.ts";
import { startDraftReviewRun } from "./draft-review.ts";
import { operator, startEngine, worker } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { currentStep } from "./step-queries.ts";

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
		const { key, runId } = await startDraftReviewRun(engine, "list");

		const runs = (await engine.runs.list({ limit: 200 })).map((r) => RunSummary.parse(r));
		const mine = runs.find((r) => r.id === runId);
		expect(mine).toMatchObject({
			definitionKey: key,
			definitionVersion: 1,
			currentStepKey: "draft",
		});

		const filtered = await engine.runs.list({ status: "succeeded", limit: 200 });
		expect(filtered.find((r) => r.id === runId)).toBeUndefined();
	});

	it("returns steps, events and the artefacts bound through an approval", async () => {
		const { key, runId } = await startDraftReviewRun(engine, "detail");
		const first = await currentStep(owner, runId);
		await engine.approvals.create(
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

		const detail = RunDetail.parse(await engine.runs.get(runId));
		expect(detail.run.id).toBe(runId);
		expect(detail.steps.map((s) => s.stepKey)).toEqual(["draft"]);
		expect(detail.steps[0]?.id).toBe(first.id);
		expect(detail.events.map((e) => e.type)).toContain("approval.requested");
		expect(detail.events.map((e) => e.id)).toEqual([...detail.events.map((e) => e.id)].sort());
		expect(detail.artefacts).toEqual([
			expect.objectContaining({ repo: `repo-${key}`, path: "brief.md", commitSha: sha }),
		]);
	});

	it("links a step's pull request and merge commit, but only into the run's repository (#178)", async () => {
		const { key, runId } = await startDraftReviewRun(engine, "links");
		const repo = `me/${key}`;
		const draft = await currentStep(owner, runId);
		await engine.approvals.create(
			{
				kind: "stage_gate",
				risk: "low",
				requestedAction: "Approve the brief",
				reason: "Draft is ready",
				riskNotes: [],
				runId,
				artefacts: [
					{ type: "brief", repo, path: "brief.md", commitSha: sha, contentHash: "sha256:1" },
				],
			},
			operator,
		);
		const mergeCommitSha = "b".repeat(40);
		await engine.runs.completeStep(
			draft.id,
			{
				outcome: "done",
				output: { pullRequestUrl: `https://github.com/${repo}/pull/5`, mergeCommitSha },
			},
			worker,
		);

		// Without a policy the page gets no links; with one it links into that repository only.
		const unlinked = RunDetail.parse(await engine.runs.get(runId));
		expect(unlinked.repositories).toEqual([]);
		expect(unlinked.steps[0]?.pullRequest).toBeNull();
		const detail = RunDetail.parse(await engine.runs.get(runId, { repos: [repo] }));
		expect(detail.repositories).toEqual([{ name: repo, url: `https://github.com/${repo}` }]);
		expect(detail.steps[0]?.pullRequest).toEqual({
			url: `https://github.com/${repo}/pull/5`,
			mergeCommitSha,
			mergeCommitUrl: `https://github.com/${repo}/commit/${mergeCommitSha}`,
		});
	});

	it("throws NotFoundError for an unknown run", async () => {
		await expect(engine.runs.get("00000000-0000-4000-8000-000000000000")).rejects.toBeInstanceOf(
			NotFoundError,
		);
	});
});

describe("archiving runs (#56)", () => {
	async function finishedRun(): Promise<string> {
		const { runId } = await startDraftReviewRun(engine, "archive");
		await engine.runs.cancel(runId, "test", operator);
		await owner.query("update workflow_run set status = 'cancelled' where id = $1", [runId]);
		return runId;
	}

	it("hides an archived run from the list, shows it on request, and audits it once", async () => {
		const runId = await finishedRun();
		expect(await engine.runs.archive(runId, operator)).toEqual({ applied: true });

		const hidden = await engine.runs.list({ limit: 200 });
		expect(hidden.find((r) => r.id === runId)).toBeUndefined();
		const shown = await engine.runs.list({ archived: "show", limit: 200 });
		expect(shown.find((r) => r.id === runId)?.archivedAt).toEqual(expect.any(String));
		// The detail page still opens for an archived run, so a link to it keeps working.
		expect(RunDetail.parse(await engine.runs.get(runId)).run.archivedAt).not.toBeNull();

		const again = await engine.runs.archive(runId, operator);
		expect(again).toMatchObject({ applied: false });
		const audit = await owner.query(
			"select actor_id, data from audit_event where action = 'workflow_run.archived' and subject_id = $1",
			[runId],
		);
		expect(audit.rows).toEqual([{ actor_id: "operator", data: { status: "cancelled" } }]);
	});

	it("refuses to archive a run that has not finished", async () => {
		const { runId } = await startDraftReviewRun(engine, "archive-active");
		await expect(engine.runs.archive(runId, operator)).rejects.toBeInstanceOf(RunStateError);
		const row = await owner.query("select archived_at from workflow_run where id = $1", [runId]);
		expect(row.rows[0].archived_at).toBeNull();
	});

	it("refuses a worker and an unknown run", async () => {
		const runId = await finishedRun();
		await expect(engine.runs.archive(runId, worker)).rejects.toBeInstanceOf(ForbiddenError);
		await expect(
			engine.runs.archive("00000000-0000-4000-8000-000000000000", operator),
		).rejects.toBeInstanceOf(NotFoundError);
	});

	it("keeps an archived failure out of the overview's recent failures", async () => {
		const runId = await finishedRun();
		await owner.query("update workflow_run set status = 'failed' where id = $1", [runId]);
		const failures = async () => (await engine.usage.overview()).recentFailures.map((r) => r.id);
		expect(await failures()).toContain(runId);
		await engine.runs.archive(runId, operator);
		expect(await failures()).not.toContain(runId);
	});

	it("ignores later events, so an archived run never goes back to an active status", async () => {
		const runId = await finishedRun();
		await engine.runs.archive(runId, operator);
		expect(await engine.runs.cancel(runId, "late", operator)).toMatchObject({ applied: false });
		const row = await owner.query("select status, archived_at from workflow_run where id = $1", [
			runId,
		]);
		expect(row.rows[0]).toMatchObject({ status: "cancelled" });
		expect(row.rows[0].archived_at).not.toBeNull();
	});

	it("is enforced by the database: an unfinished run cannot carry archived_at", async () => {
		const { runId } = await startDraftReviewRun(engine, "archive-ck");
		await expect(
			owner.query("update workflow_run set archived_at = now() where id = $1", [runId]),
		).rejects.toThrow(/workflow_run_archived_ck/);
	});
});
