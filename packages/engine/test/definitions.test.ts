// Issue #133: retiring workflow definitions that no run uses.
import { DefinitionSummary } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { retireBlocker } from "../src/definitions.ts";
import {
	DefinitionStateError,
	ForbiddenError,
	NotFoundError,
	type WorkflowEngine,
} from "../src/index.ts";
import { draftReviewDefinition, uniqueKey } from "./draft-review.ts";
import { operator, startEngine, worker } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";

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

/** A fresh key with versions 1..count, none of them used. Returns their ids, oldest first. */
async function versions(count: number): Promise<{ key: string; ids: string[] }> {
	const key = uniqueKey("retire");
	const ids: string[] = [];
	for (let version = 1; version <= count; version++) {
		ids.push(
			(await engine.runs.registerDefinition(draftReviewDefinition(key, version), operator)).id,
		);
	}
	return { key, ids };
}

async function summaryOf(definitionId: string): Promise<DefinitionSummary> {
	const found = (await engine.definitions.list()).find((d) => d.id === definitionId);
	if (!found) throw new Error(`definition ${definitionId} is not listed`);
	return DefinitionSummary.parse(found);
}

async function startedVersion(key: string): Promise<number> {
	const { runId } = await engine.runs.start({ definitionKey: key }, operator);
	return (await engine.runs.get(runId)).run.definitionVersion;
}

describe("retiring a definition", () => {
	it("lists definitions with their runs, retires an unused one, and audits it", async () => {
		const { key, ids } = await versions(2);
		const [v1, v2] = ids as [string, string];
		await engine.runs.start({ definitionKey: key, version: 2 }, operator);
		expect(await summaryOf(v2)).toMatchObject({ key, version: 2, runCount: 1 });
		expect(await summaryOf(v2)).toMatchObject({ retireBlocker: "used_by_runs" });

		const retired = await engine.definitions.retire(v1, operator);
		expect(retired).toMatchObject({ version: 1, retireBlocker: null });
		expect(retired.retiredAt).not.toBeNull();
		expect(await summaryOf(v1)).toEqual(retired);
		const audits = await owner.query(
			"select data from audit_event where action = 'workflow_definition.retired' and subject_id = $1",
			[v1],
		);
		expect(audits.rows).toEqual([{ data: { key, version: 1 } }]);
	});

	it("starts the newest active version, and refuses a retired one by version", async () => {
		const { key, ids } = await versions(2);
		await engine.definitions.retire(ids[1] as string, operator);
		expect(await startedVersion(key)).toBe(1);
		await expect(
			engine.runs.start({ definitionKey: key, version: 2 }, operator),
		).rejects.toBeInstanceOf(DefinitionStateError);
	});

	it("refuses a used definition, a retired one, a worker and an unknown id", async () => {
		const { key, ids } = await versions(1);
		const [only] = ids as [string];
		await engine.runs.start({ definitionKey: key }, operator);
		await expect(engine.definitions.retire(only, operator)).rejects.toThrow(/runs use it/);
		expect((await summaryOf(only)).retiredAt).toBeNull();

		const unused = (await versions(1)).ids[0] as string;
		await expect(engine.definitions.retire(unused, worker)).rejects.toBeInstanceOf(ForbiddenError);
		await engine.definitions.retire(unused, operator);
		await expect(engine.definitions.retire(unused, operator)).rejects.toThrow(/already retired/);
		await expect(
			engine.definitions.retire("00000000-0000-4000-8000-000000000000", operator),
		).rejects.toBeInstanceOf(NotFoundError);
	});

	it("stays retired when the same definition is registered again, as the API does at startup", async () => {
		const { key, ids } = await versions(1);
		const retired = await engine.definitions.retire(ids[0] as string, operator);
		const again = await engine.runs.registerDefinition(draftReviewDefinition(key, 1), operator);
		expect(again).toEqual({ id: retired.id, created: false });
		expect((await summaryOf(retired.id)).retiredAt).toBe(retired.retiredAt);
	});

	it("never leaves a retired definition with a run when both race", async () => {
		for (let i = 0; i < 10; i++) {
			const { key, ids } = await versions(1);
			const [id] = ids as [string];
			await Promise.allSettled([
				engine.runs.start({ definitionKey: key }, operator),
				engine.definitions.retire(id, operator),
			]);
			const after = await summaryOf(id);
			// Exactly one wins: a run on an active definition, or a retired one with no run.
			expect(after.retiredAt === null).toBe(after.runCount === 1);
		}
	});
});

describe("the factory's own workflows", () => {
	const facts = { retiredAt: null, runCount: 0 };

	it.each([
		[
			"the newest active product.define",
			{ key: "product.define", isNewestActive: true },
			"newest_of_factory_workflow",
		],
		[
			"the newest active opportunity.assess",
			{ key: "opportunity.assess", isNewestActive: true },
			"newest_of_factory_workflow",
		],
		["an older product.define", { key: "product.define", isNewestActive: false }, null],
		[
			"the newest version of any other workflow",
			{ key: "demo.approval", isNewestActive: true },
			null,
		],
	])("%s: blocker %s", (_, row, blocker) => {
		expect(retireBlocker({ ...facts, ...row })).toBe(blocker);
	});

	it("keeps the newest product.define in the database", async () => {
		await engine.runs.registerDefinition(draftReviewDefinition("product.define"), operator);
		const newest = (await engine.definitions.list()).find((d) => d.key === "product.define");
		if (!newest) throw new Error("product.define is not listed");
		expect(newest.retireBlocker).not.toBeNull();
		await expect(engine.definitions.retire(newest.id, operator)).rejects.toBeInstanceOf(
			DefinitionStateError,
		);
	});
});
