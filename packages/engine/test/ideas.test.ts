import { IdeaView } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	ForbiddenError,
	IdeaStateError,
	NotFoundError,
	type WorkflowEngine,
} from "../src/index.ts";
import { draftReviewDefinition } from "./draft-review.ts";
import { operator, startEngine, worker } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";

let engine: WorkflowEngine;
let owner: pg.Client;

beforeAll(async () => {
	engine = await startEngine();
	owner = await ownerClient();
	// The real definition arrives with the Stage 1 workflow (#17); any definition proves the wiring.
	await engine.runs.registerDefinition(draftReviewDefinition("opportunity.assess"), operator);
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
		const created = IdeaView.parse(await engine.ideas.create(newIdea, operator));
		expect(created).toMatchObject({
			title: "Tidy inbox",
			status: "captured",
			tags: ["ops"],
			verdict: null,
			score: null,
			assessmentRunId: null,
		});
		expect(await engine.ideas.get(created.id)).toEqual(created);
		expect((await engine.ideas.list({ limit: 200 })).map((i) => i.id)).toContain(created.id);
		expect(await auditFor("idea.created", created.id)).toHaveLength(1);
	});

	it("filters the list by status", async () => {
		const created = await engine.ideas.create({ ...newIdea, title: "Filter me" }, operator);
		const captured = await engine.ideas.list({ status: "captured", limit: 200 });
		const accepted = await engine.ideas.list({ status: "accepted", limit: 200 });
		expect(captured.map((i) => i.id)).toContain(created.id);
		expect(accepted.map((i) => i.id)).not.toContain(created.id);
	});

	it("refuses a worker, and answers not found for an unknown idea", async () => {
		await expect(engine.ideas.create(newIdea, worker)).rejects.toThrow(ForbiddenError);
		await expect(engine.ideas.get("00000000-0000-4000-8000-000000000000")).rejects.toThrow(
			NotFoundError,
		);
	});

	it("rejects a score outside 0..100 at the database", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		await expect(
			owner.query("update idea set score = 101 where id = $1", [created.id]),
		).rejects.toThrow(/idea_score_ck/);
	});
});

describe("start assessment", () => {
	it("starts the run with the idea in its context and audits both changes", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		const { runId } = await engine.ideas.startAssessment(created.id, operator);

		const after = await engine.ideas.get(created.id);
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
		const created = await engine.ideas.create(newIdea, operator);
		await engine.ideas.startAssessment(created.id, operator);
		await expect(engine.ideas.startAssessment(created.id, operator)).rejects.toThrow(
			IdeaStateError,
		);
		const runs = await owner.query(
			"select count(*)::int as n from workflow_run where context->>'ideaId' = $1",
			[created.id],
		);
		expect(runs.rows[0].n).toBe(1);
	});

	it("starts only one run when two calls race", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		const results = await Promise.allSettled([
			engine.ideas.startAssessment(created.id, operator),
			engine.ideas.startAssessment(created.id, operator),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const runs = await owner.query(
			"select count(*)::int as n from workflow_run where context->>'ideaId' = $1",
			[created.id],
		);
		expect(runs.rows[0].n).toBe(1);
	});

	it("leaves the idea captured and unaudited when the workflow is missing", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		// Files run one at a time against this database, so renaming the definition for the
		// length of this test cannot affect another file.
		await owner.query(
			"update workflow_definition set key = 'opportunity.assess.hidden' where key = 'opportunity.assess'",
		);
		try {
			await expect(engine.ideas.startAssessment(created.id, operator)).rejects.toThrow(
				NotFoundError,
			);
		} finally {
			await owner.query(
				"update workflow_definition set key = 'opportunity.assess' where key = 'opportunity.assess.hidden'",
			);
		}
		expect(await engine.ideas.get(created.id)).toMatchObject({
			status: "captured",
			assessmentRunId: null,
		});
		expect(await auditFor("idea.assessment_started", created.id)).toHaveLength(0);
	});

	it("refuses a worker and answers not found for an unknown idea", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		await expect(engine.ideas.startAssessment(created.id, worker)).rejects.toThrow(ForbiddenError);
		await expect(
			engine.ideas.startAssessment("00000000-0000-4000-8000-000000000000", operator),
		).rejects.toThrow(NotFoundError);
	});
});

describe("edit idea", () => {
	it("changes the given fields only and audits which", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		const edited = await engine.ideas.edit(created.id, { title: "Tidy the inbox" }, operator);
		expect(edited).toMatchObject({ title: "Tidy the inbox", tags: ["ops"], status: "captured" });
		expect(await auditFor("idea.edited", created.id)).toEqual([{ data: { fields: ["title"] } }]);
	});

	it("locks the text once the assessment has started", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		await engine.ideas.startAssessment(created.id, operator);
		await expect(engine.ideas.edit(created.id, { title: "Too late" }, operator)).rejects.toThrow(
			IdeaStateError,
		);
		expect((await engine.ideas.get(created.id)).title).toBe("Tidy inbox");
		expect(await auditFor("idea.edited", created.id)).toHaveLength(0);
	});

	it("refuses a worker and an unknown idea", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		await expect(engine.ideas.edit(created.id, { title: "x" }, worker)).rejects.toThrow(
			ForbiddenError,
		);
		await expect(
			engine.ideas.edit("00000000-0000-4000-8000-000000000000", { title: "x" }, operator),
		).rejects.toThrow(NotFoundError);
	});
});

describe("archive idea", () => {
	it("hides the idea from the list unless archived are asked for, and audits it", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		expect(await engine.ideas.archive(created.id, operator)).toEqual({ applied: true });
		const ids = async (archived: "hide" | "show") =>
			(await engine.ideas.list({ archived, limit: 200 })).map((i) => i.id);
		expect(await ids("hide")).not.toContain(created.id);
		expect(await ids("show")).toContain(created.id);
		expect((await engine.ideas.get(created.id)).archivedAt).not.toBeNull();
		expect(await auditFor("idea.archived", created.id)).toEqual([{ data: { status: "captured" } }]);
	});

	it("does nothing the second time and writes no second audit event", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		await engine.ideas.archive(created.id, operator);
		expect(await engine.ideas.archive(created.id, operator)).toMatchObject({ applied: false });
		expect(await auditFor("idea.archived", created.id)).toHaveLength(1);
	});

	it("refuses an idea that is being assessed", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		await engine.ideas.startAssessment(created.id, operator);
		await expect(engine.ideas.archive(created.id, operator)).rejects.toThrow(IdeaStateError);
	});

	it("refuses a worker and an unknown idea", async () => {
		const created = await engine.ideas.create(newIdea, operator);
		await expect(engine.ideas.archive(created.id, worker)).rejects.toThrow(ForbiddenError);
		await expect(
			engine.ideas.archive("00000000-0000-4000-8000-000000000000", operator),
		).rejects.toThrow(NotFoundError);
	});
});
