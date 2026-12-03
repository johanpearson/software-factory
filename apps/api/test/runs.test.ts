import { RunDetail, RunSummary } from "@factory/contracts";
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
const missing = "00000000-0000-4000-8000-000000000000";

describe("runs API", () => {
	it("answers 401 without an actor", async () => {
		for (const url of ["/runs", `/runs/${missing}`]) {
			const res = await app.inject({ method: "GET", url });
			expect(res.statusCode, url).toBe(401);
		}
	});

	it("lists a started run and returns its detail", async () => {
		const key = `test.runs-api.${Date.now()}`;
		await engine.registerDefinition(
			{
				key,
				version: 1,
				start: "gate",
				steps: {
					gate: {
						type: "approval",
						kind: "stage_gate",
						risk: "low",
						requestedAction: "Approve",
						reason: "Test",
						next: [
							{ when: { outcome: "approved" }, to: "$succeed" },
							{ when: { outcome: "changes_requested" }, to: "gate" },
							{ when: { outcome: "rejected" }, to: "$fail" },
						],
					},
				},
			},
			operator,
		);
		const { runId } = await engine.startRun({ definitionKey: key }, operator);

		const list = await app.inject({ method: "GET", url: "/runs?limit=200", headers: asOperator });
		expect(list.statusCode).toBe(200);
		const runs = (list.json() as { runs: unknown[] }).runs.map((r) => RunSummary.parse(r));
		expect(runs.find((r) => r.id === runId)?.status).toBe("waiting_approval");

		const detail = await app.inject({ method: "GET", url: `/runs/${runId}`, headers: asOperator });
		expect(detail.statusCode).toBe(200);
		expect(RunDetail.parse(detail.json()).steps.map((s) => s.stepKey)).toEqual(["gate"]);
	});

	it("rejects a bad query and answers 404 for an unknown run", async () => {
		const bad = await app.inject({ method: "GET", url: "/runs?status=nope", headers: asOperator });
		expect(bad.statusCode).toBe(400);
		const none = await app.inject({ method: "GET", url: `/runs/${missing}`, headers: asOperator });
		expect(none.statusCode).toBe(404);
	});
});
