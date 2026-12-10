// Issue #182: a failed or cancelled run hands its idea or product back, so it can be started again.
import { ProductId } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkflowEngine } from "../src/index.ts";
import { draftReviewDefinition } from "./draft-review.ts";
import { operator, startEngine, worker } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { runRow } from "./run-row.ts";
import { currentStep } from "./step-queries.ts";

let engine: WorkflowEngine;
let owner: pg.Client;

beforeAll(async () => {
	engine = await startEngine();
	owner = await ownerClient();
	// Any definition will do: only the run's end matters here.
	for (const key of ["opportunity.assess", "product.define"]) {
		await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
	}
});

afterAll(async () => {
	await engine?.stop();
	await owner?.end();
});

/** What a run is working on: how to start it, and where its status lives. */
interface Subject {
	table: "idea" | "product";
	startedStatus: string;
	releasedStatus: string;
	create: () => Promise<string>;
	start: (id: string) => Promise<{ runId: string }>;
}

const newIdea = async () =>
	(
		await engine.ideas.create(
			{ title: "Release me", description: "", tags: [], source: "manual" },
			operator,
		)
	).id;

const assessment: Subject = {
	table: "idea",
	startedStatus: "assessing",
	releasedStatus: "captured",
	create: newIdea,
	start: (id) => engine.ideas.startAssessment(id, operator),
};

const definition: Subject = {
	table: "product",
	startedStatus: "defining",
	releasedStatus: "draft",
	create: async () => {
		const ideaId = await newIdea();
		await owner.query("update idea set status = 'accepted' where id = $1", [ideaId]);
		const product = await engine.products.promote(
			{ ideaId, input: { name: "Release me" }, repo: "operator/incubator" },
			operator,
		);
		return product.id;
	},
	start: (id) => engine.products.define(ProductId.parse(id), operator),
};

/** A subject with its run under way. */
interface Started {
	subject: Subject;
	id: string;
	runId: string;
}

const endings = {
	cancelled: (s: Started) => engine.runs.cancel(s.runId, "operator changed their mind", operator),
	failed: async (s: Started) =>
		engine.runs.failStep(
			(await currentStep(owner, s.runId)).id,
			{ error: "tool crashed", retryable: false },
			worker,
		),
};

async function statusOf({ subject, id }: Started): Promise<string> {
	const { rows } = await owner.query<{ status: string }>(
		`select status from ${subject.table} where id = $1`,
		[id],
	);
	return rows[0]?.status ?? "missing";
}

async function releases({ subject, id }: Started) {
	const { rows } = await owner.query(
		"select actor_type, data from audit_event where action = $1 and subject_id = $2",
		[`${subject.table}.released`, id],
	);
	return rows;
}

describe.each([
	["an assessment", assessment],
	["a product definition", definition],
])("when %s run ends without a decision", (_, subject) => {
	it.each(["cancelled", "failed"] as const)("hands the subject back once %s", async (ending) => {
		const id = await subject.create();
		const started: Started = { subject, id, runId: (await subject.start(id)).runId };
		const { runId } = started;
		expect(await statusOf(started)).toBe(subject.startedStatus);

		await endings[ending](started);
		expect((await runRow(owner, runId)).status).toBe(ending);
		expect(await statusOf(started)).toBe(subject.releasedStatus);
		expect(await releases(started)).toEqual([
			{
				actor_type: "system",
				data: { runId, runStatus: ending, status: subject.releasedStatus },
			},
		]);

		// The point of the release: the operator can start it again.
		const again = { ...started, runId: (await subject.start(id)).runId };
		expect(again.runId).not.toBe(runId);
		expect(await statusOf(again)).toBe(subject.startedStatus);
	});
});
