import { CostReport, Overview, UsageSummary } from "@factory/contracts";
import { type Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { AuthModule } from "../src/auth/index.ts";

const operator: Actor = { type: "operator", id: "operator" };
// Login is covered in auth.test.ts; here a header picks the caller.
const auth: AuthModule = {
	authenticate: async (req) =>
		req.headers["x-test-actor"] === "operator"
			? { actor: operator, credential: { kind: "token" } }
			: null,
	registerRoutes: () => {},
};

let engine: WorkflowEngine;
let app: FastifyInstance;

beforeAll(async () => {
	engine = new WorkflowEngine({ connectionString: inject("appUrl"), pollingIntervalSeconds: 0.5 });
	await engine.start();
	app = buildApp({ engine, auth });
});

afterAll(async () => {
	await app?.close();
	await engine?.stop();
});

const asOperator = { "x-test-actor": "operator" };

describe("usage and overview API", () => {
	it("answers 401 without an actor", async () => {
		for (const url of ["/usage", "/usage/cost", "/overview"]) {
			const res = await app.inject({ method: "GET", url });
			expect(res.statusCode, url).toBe(401);
		}
	});

	it("serves the read models in their contract shape", async () => {
		const usage = await app.inject({ method: "GET", url: "/usage", headers: asOperator });
		expect(usage.statusCode).toBe(200);
		expect(UsageSummary.parse(usage.json()).totals.sessions).toBeGreaterThanOrEqual(0);

		const cost = await app.inject({ method: "GET", url: "/usage/cost", headers: asOperator });
		expect(cost.statusCode).toBe(200);
		expect(CostReport.parse(cost.json()).weeks).toHaveLength(8);

		const overview = await app.inject({ method: "GET", url: "/overview", headers: asOperator });
		expect(overview.statusCode).toBe(200);
		expect(Overview.parse(overview.json()).pendingApprovals).toBeGreaterThanOrEqual(0);
	});

	it("rejects a bad or backwards range with 400", async () => {
		for (const query of [
			"from=yesterday",
			"from=2026-12-03T10:00:00Z&to=2026-12-03T09:00:00Z",
			"unknown=1",
		]) {
			const res = await app.inject({ method: "GET", url: `/usage?${query}`, headers: asOperator });
			expect(res.statusCode, query).toBe(400);
		}
	});
});
