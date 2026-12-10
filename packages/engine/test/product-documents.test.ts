// The documents the product page lists after product.define (#197).
import { ProductDocument, ProductId } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotFoundError, type WorkflowEngine } from "../src/index.ts";
import { startDraftReviewRun } from "./draft-review.ts";
import { operator, startEngine } from "./helpers.ts";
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
type Letter = string;
interface Gate {
	runId: string;
	files: { path: string; c: Letter }[];
	decided?: { status: "approved" | "changes_requested"; at: string };
}

/** A product whose definition run is a fresh draft-review run. */
async function definedProduct(): Promise<{ productId: ProductId; runId: string }> {
	const { id: ideaId } = await engine.ideas.create(
		{ title: "Docs idea", description: "", tags: [], source: "manual" },
		operator,
	);
	await owner.query("update idea set status = 'accepted' where id = $1", [ideaId]);
	const product = await engine.products.promote(
		{ ideaId, input: { name: "Docs product" }, repo },
		operator,
	);
	const { runId } = await startDraftReviewRun(engine, "product-docs");
	await owner.query("update product set define_run_id = $1 where id = $2", [runId, product.id]);
	return { productId: product.id, runId };
}

/** An approval on the run binding these files, decided directly in the database when asked. */
async function gate({ runId, files, decided }: Gate): Promise<void> {
	const created = await engine.approvals.create(
		{
			kind: "stage_gate",
			risk: "low",
			requestedAction: "Approve the scope",
			reason: "Stage gate",
			riskNotes: [],
			runId,
			artefacts: files.map(({ path, c }) => ({
				type: "prd",
				repo,
				path,
				commitSha: c.repeat(40),
				contentHash: `sha256:${c}`,
			})),
		},
		operator,
	);
	if (!decided) return;
	await owner.query(
		"update approval set status = $1, decided_at = $2, approver = 'operator', decision_reason = 'ok' where id = $3",
		[decided.status, decided.at, created.id],
	);
}

describe("a product's documents", () => {
	it("lists what was approved, at the commit approved last, and leaves drafts out", async () => {
		const { productId, runId } = await definedProduct();
		const at = (minute: number) => `2026-12-10T10:0${minute}:00Z`;
		await gate({
			runId,
			files: [
				{ path: "products/p/prd.md", c: "a" },
				{ path: "products/p/scope.md", c: "a" },
			],
			decided: { status: "approved", at: at(1) },
		});
		await gate({
			runId,
			files: [{ path: "products/p/prd.md", c: "c" }],
			decided: { status: "changes_requested", at: at(2) },
		});
		await gate({
			runId,
			files: [{ path: "products/p/prd.md", c: "b" }],
			decided: { status: "approved", at: at(3) },
		});
		await gate({ runId, files: [{ path: "products/p/personas.md", c: "d" }] });

		const documents = (await engine.products.documents(productId)).map((d) =>
			ProductDocument.parse(d),
		);
		expect(documents.map((d) => [d.path, d.commitSha[0]])).toEqual([
			["products/p/prd.md", "b"],
			["products/p/scope.md", "a"],
		]);
		expect(documents[0]).toMatchObject({ repo, type: "prd", id: expect.any(String) });
	});

	it("has none before the definition run starts, and refuses an unknown product", async () => {
		const { productId } = await definedProduct();
		await owner.query("update product set define_run_id = null where id = $1", [productId]);
		expect(await engine.products.documents(productId)).toEqual([]);
		await expect(
			engine.products.documents(ProductId.parse("00000000-0000-4000-8000-000000000000")),
		).rejects.toBeInstanceOf(NotFoundError);
	});
});
