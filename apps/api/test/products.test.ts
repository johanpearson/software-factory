import { DefineProductResponse, ProductView, UsageTotals } from "@factory/contracts";
import { type Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { AuthModule } from "../src/auth/index.ts";
import { registerShippedWorkflows } from "./shipped-workflows.ts";

const operator: Actor = { type: "operator", id: "operator" };
const worker: Actor = { type: "worker", id: "11111111-1111-4111-8111-111111111111" };
const actors: Record<string, Actor> = { operator, worker };
const auth: AuthModule = {
	authenticate: async (req) => {
		const actor = actors[String(req.headers["x-test-actor"])];
		return actor ? { actor, credential: { kind: "token" } } : null;
	},
	registerRoutes: () => {},
};

let engine: WorkflowEngine;
let owner: pg.Client;
let app: FastifyInstance;
let appWithoutRepo: FastifyInstance;

beforeAll(async () => {
	engine = new WorkflowEngine({ connectionString: inject("appUrl"), pollingIntervalSeconds: 0.5 });
	await engine.start();
	owner = new pg.Client({ connectionString: inject("ownerUrl") });
	await owner.connect();
	await registerShippedWorkflows(engine, operator);
	app = buildApp({ engine, auth, incubatorRepo: "operator/incubator" });
	appWithoutRepo = buildApp({ engine, auth });
});

afterAll(async () => {
	await app?.close();
	await appWithoutRepo?.close();
	await engine?.stop();
	await owner?.end();
});

const asOperator = { "x-test-actor": "operator" };
const asWorker = { "x-test-actor": "worker" };

async function acceptedIdea(status = "accepted"): Promise<string> {
	const created = await engine.ideas.create(
		{ title: "Tidy inbox", description: "", tags: [], source: "manual" },
		operator,
	);
	await owner.query("update idea set status = $1 where id = $2", [status, created.id]);
	return created.id;
}

const promote = (ideaId: string, headers = asOperator, target = app) =>
	target.inject({
		method: "POST",
		url: `/ideas/${ideaId}/promote`,
		headers,
		payload: { name: "Inbox tidy" },
	});

describe("products API", () => {
	it("promotes an accepted idea, then serves it from the list and by id", async () => {
		const res = await promote(await acceptedIdea());
		expect(res.statusCode, res.body).toBe(201);
		const product = ProductView.parse(res.json());
		expect(product.docsPath).toBe(`products/${product.id}`);

		const one = await app.inject({
			method: "GET",
			url: `/products/${product.id}`,
			headers: asOperator,
		});
		expect(ProductView.parse(one.json())).toEqual(product);
		const list = await app.inject({ method: "GET", url: "/products", headers: asOperator });
		expect(list.json().products.map((p: ProductView) => p.id)).toContain(product.id);
	});

	it("answers 409 for an idea that is not accepted, or already promoted", async () => {
		expect((await promote(await acceptedIdea("captured"))).statusCode).toBe(409);
		const ideaId = await acceptedIdea();
		expect((await promote(ideaId)).statusCode).toBe(201);
		expect((await promote(ideaId)).statusCode).toBe(409);
	});

	it("answers 401, 403, 404, 400 and 503 where they apply", async () => {
		const ideaId = await acceptedIdea();
		expect((await promote(ideaId, {} as never)).statusCode).toBe(401);
		expect((await promote(ideaId, asWorker as never)).statusCode).toBe(403);
		expect((await promote("00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
		const blank = await app.inject({
			method: "POST",
			url: `/ideas/${ideaId}/promote`,
			headers: asOperator,
			payload: { name: " " },
		});
		expect(blank.statusCode).toBe(400);
		expect((await promote(ideaId, asOperator, appWithoutRepo)).statusCode).toBe(503);
		const unknown = await app.inject({
			method: "GET",
			url: "/products/00000000-0000-4000-8000-000000000000",
			headers: asOperator,
		});
		expect(unknown.statusCode).toBe(404);
	});
});

/** A call on one product, `/products/<id>/<action>`. */
const onProduct =
	(method: "GET" | "POST", action: "usage" | "define") =>
	(productId: string, headers: Record<string, string> = asOperator) =>
		app.inject({ method, url: `/products/${productId}/${action}`, headers });

const newProduct = async () => ProductView.parse((await promote(await acceptedIdea())).json());

describe("product usage", () => {
	const usage = onProduct("GET", "usage");

	it("serves the product's totals, and answers 401 and 404 where they apply", async () => {
		const product = await newProduct();
		const res = await usage(product.id);
		expect(res.statusCode, res.body).toBe(200);
		expect(UsageTotals.parse(res.json())).toMatchObject({ sessions: 0, notionalCostUsd: 0 });
		expect((await usage(product.id, {})).statusCode).toBe(401);
		expect((await usage("00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
	});
});

const define = onProduct("POST", "define");

describe("defining a product", () => {
	it("starts the run, links it on the product, and refuses a second start with 409", async () => {
		const promoted = await newProduct();
		const res = await define(promoted.id);
		expect(res.statusCode, res.body).toBe(201);
		const { runId } = DefineProductResponse.parse(res.json());

		const one = await app.inject({
			method: "GET",
			url: `/products/${promoted.id}`,
			headers: asOperator,
		});
		expect(ProductView.parse(one.json())).toMatchObject({ status: "defining", defineRunId: runId });
		expect((await define(promoted.id)).statusCode).toBe(409);
	});

	it("answers 401, 403 and 404 where they apply", async () => {
		const promoted = await newProduct();
		expect((await define(promoted.id, {})).statusCode).toBe(401);
		expect((await define(promoted.id, asWorker)).statusCode).toBe(403);
		expect((await define("00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
	});
});
