import { ProductId, ProductView } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	ForbiddenError,
	IdeaStateError,
	NotFoundError,
	type WorkflowEngine,
} from "../src/index.ts";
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

const repo = "operator/incubator";

async function ideaWithStatus(status: string): Promise<string> {
	const created = await engine.ideas.create(
		{ title: `Idea ${status}`, description: "", tags: [], source: "manual" },
		operator,
	);
	await owner.query("update idea set status = $1 where id = $2", [status, created.id]);
	return created.id;
}

const promote = (ideaId: string, actor = operator) =>
	engine.products.promote({ ideaId, input: { name: "Inbox tidy" }, repo }, actor);

describe("promoting an idea", () => {
	it("creates a draft product with docs under products/<id>, and audits it", async () => {
		const ideaId = await ideaWithStatus("accepted");
		const created = ProductView.parse(await promote(ideaId));
		expect(created).toMatchObject({
			ideaId,
			name: "Inbox tidy",
			status: "draft",
			repo,
			docsPath: `products/${created.id}`,
		});
		expect(await engine.products.get(created.id)).toEqual(created);
		expect((await engine.products.list(200)).map((p) => p.id)).toContain(created.id);
		const audits = await owner.query(
			"select 1 from audit_event where action = 'product.created' and subject_id = $1",
			[created.id],
		);
		expect(audits.rowCount).toBe(1);
	});

	it("refuses a second product for the same idea", async () => {
		const ideaId = await ideaWithStatus("accepted");
		await promote(ideaId);
		await expect(promote(ideaId)).rejects.toBeInstanceOf(IdeaStateError);
		const count = await owner.query("select 1 from product where idea_id = $1", [ideaId]);
		expect(count.rowCount).toBe(1);
	});

	it.each(["captured", "assessing", "rejected"])("refuses a %s idea", async (status) => {
		await expect(promote(await ideaWithStatus(status))).rejects.toBeInstanceOf(IdeaStateError);
	});

	it("refuses a non-operator and an unknown idea", async () => {
		await expect(promote(await ideaWithStatus("accepted"), worker)).rejects.toBeInstanceOf(
			ForbiddenError,
		);
		await expect(promote("00000000-0000-4000-8000-000000000000")).rejects.toBeInstanceOf(
			NotFoundError,
		);
		await expect(
			engine.products.get(ProductId.parse("00000000-0000-4000-8000-000000000000")),
		).rejects.toBeInstanceOf(NotFoundError);
	});
});

// Checked by tsc as much as by Vitest: the brand is what keeps another id out (#210).
describe("ProductId", () => {
	it("refuses a plain string at compile time and anything but a uuid at runtime", async () => {
		const ideaId = await ideaWithStatus("accepted");
		// @ts-expect-error an idea id is a string, not a ProductId
		await expect(engine.products.get(ideaId)).rejects.toBeInstanceOf(NotFoundError);
		expect(ProductId.safeParse("not-a-uuid").success).toBe(false);
	});
});
