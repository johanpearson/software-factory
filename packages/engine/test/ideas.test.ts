import { IdeaView } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	ForbiddenError,
	IdeaStateError,
	NotFoundError,
	type WorkflowEngine,
} from "../src/index.ts";
import { draftReviewDefinition, operator, ownerClient, startEngine, worker } from "./helpers.ts";

let engine: WorkflowEngine;
let owner: pg.Client;

beforeAll(async () => {
	engine = await startEngine();
	owner = await ownerClient();
	// The real definition arrives with the Stage 1 workflow (#17); any definition proves the wiring.
	await engine.registerDefinition(draftReviewDefinition("opportunity.assess"), operator);
});

afterAll(async () => {
	await engine?.stop();
	await owner?.end();
});

const newIdea = { title: "Tidy inbox", description: "", tags: ["ops"], source: "manual" };
const auditFor = async (action: string, subjectId: string) =>
	(
		await owner.query("select data from audit_event where action = $1 and subject_id = $2", [
			action,
			subjectId,
		])
	).rows;

describe("ideas", () => {
	it("creates, gets and lists an idea, and audits the creation", async () => {
		const created = IdeaView.parse(await engine.createIdea(newIdea, operator));
		expect(created).toMatchObject({
			title: "Tidy inbox",
			status: "captured",
			tags: ["ops"],
			verdict: null,
			score: null,
			assessmentRunId: null,
		});
		expect(await engine.getIdea(created.id)).toEqual(created);
		expect((await engine.listIdeas({ limit: 200 })).map((i) => i.id)).toContain(created.id);
		expect(await auditFor("idea.created", created.id)).toHaveLength(1);
	});

	it("filters the list by status", async () => {
		const created = await engine.createIdea({ ...newIdea, title: "Filter me" }, operator);
		const captured = await engine.listIdeas({ status: "captured", limit: 200 });
		const accepted = await engine.listIdeas({ status: "accepted", limit: 200 });
		expect(captured.map((i) => i.id)).toContain(created.id);
		expect(accepted.map((i) => i.id)).not.toContain(created.id);
	});

	it("refuses a worker, and answers not found for an unknown idea", async () => {
		await expect(engine.createIdea(newIdea, worker)).rejects.toThrow(ForbiddenError);
		await expect(engine.getIdea("00000000-0000-4000-8000-000000000000")).rejects.toThrow(
			NotFoundError,
		);
	});

	it("rejects a score outside 0..100 at the database", async () => {
		const created = await engine.createIdea(newIdea, operator);
		await expect(
			owner.query("update idea set score = 101 where id = $1", [created.id]),
		).rejects.toThrow(/idea_score_ck/);
	});
});

describe("start assessment", () => {
	it("starts the run with the idea in its context and audits both changes", async () => {
		const created = await engine.createIdea(newIdea, operator);
		const { runId } = await engine.startIdeaAssessment(created.id, operator);

		const after = await engine.getIdea(created.id);
		expect(after).toMatchObject({ status: "assessing", assessmentRunId: runId });
		const run = await owner.query("select context from workflow_run where id = $1", [runId]);
		// The agent has no database access, so what the idea is must travel in the context.
		expect(run.rows[0].context).toEqual({
			ideaId: created.id,
			idea: { title: "Tidy inbox", description: "", tags: ["ops"] },
		});
		expect(await auditFor("idea.assessment_started", created.id)).toEqual([{ data: { runId } }]);
		expect(await auditFor("workflow_run.started", runId)).toHaveLength(1);
	});

	it("refuses a second start and leaves one run", async () => {
		const created = await engine.createIdea(newIdea, operator);
		await engine.startIdeaAssessment(created.id, operator);
		await expect(engine.startIdeaAssessment(created.id, operator)).rejects.toThrow(IdeaStateError);
		const runs = await owner.query(
			"select count(*)::int as n from workflow_run where context->>'ideaId' = $1",
			[created.id],
		);
		expect(runs.rows[0].n).toBe(1);
	});

	it("starts only one run when two calls race", async () => {
		const created = await engine.createIdea(newIdea, operator);
		const results = await Promise.allSettled([
			engine.startIdeaAssessment(created.id, operator),
			engine.startIdeaAssessment(created.id, operator),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const runs = await owner.query(
			"select count(*)::int as n from workflow_run where context->>'ideaId' = $1",
			[created.id],
		);
		expect(runs.rows[0].n).toBe(1);
	});

	it("leaves the idea captured and unaudited when the workflow is missing", async () => {
		const created = await engine.createIdea(newIdea, operator);
		// Files run one at a time against this database, so renaming the definition for the
		// length of this test cannot affect another file.
		await owner.query(
			"update workflow_definition set key = 'opportunity.assess.hidden' where key = 'opportunity.assess'",
		);
		try {
			await expect(engine.startIdeaAssessment(created.id, operator)).rejects.toThrow(NotFoundError);
		} finally {
			await owner.query(
				"update workflow_definition set key = 'opportunity.assess' where key = 'opportunity.assess.hidden'",
			);
		}
		expect(await engine.getIdea(created.id)).toMatchObject({
			status: "captured",
			assessmentRunId: null,
		});
		expect(await auditFor("idea.assessment_started", created.id)).toHaveLength(0);
	});

	it("refuses a worker and answers not found for an unknown idea", async () => {
		const created = await engine.createIdea(newIdea, operator);
		await expect(engine.startIdeaAssessment(created.id, worker)).rejects.toThrow(ForbiddenError);
		await expect(
			engine.startIdeaAssessment("00000000-0000-4000-8000-000000000000", operator),
		).rejects.toThrow(NotFoundError);
	});
});
