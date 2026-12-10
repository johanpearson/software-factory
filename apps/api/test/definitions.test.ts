import { DefinitionList, DefinitionSummary } from "@factory/contracts";
import { type Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { AuthModule } from "../src/auth/index.ts";

const operator: Actor = { type: "operator", id: "operator" };
const worker: Actor = { type: "worker", id: "11111111-1111-4111-8111-111111111111" };
const actors: Record<string, Actor> = { operator, worker };
// Login is covered in auth.test.ts; here a header picks the caller.
const auth: AuthModule = {
	authenticate: async (req) => {
		const actor = actors[String(req.headers["x-test-actor"])];
		return actor ? { actor, credential: { kind: "token" } } : null;
	},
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

async function unusedDefinition(): Promise<string> {
	const key = `test.api-retire.${crypto.randomUUID().slice(0, 8)}`;
	const { id } = await engine.runs.registerDefinition(
		{
			key,
			version: 1,
			start: "only",
			steps: {
				only: {
					type: "agent_task",
					role: "product_manager",
					instructions: "x",
					next: [{ to: "$succeed" }],
				},
			},
		},
		operator,
	);
	return id;
}

const retire = (id: string, headers: Record<string, string> = asOperator) =>
	app.inject({ method: "POST", url: `/workflows/${id}/retire`, headers });

describe("workflow definitions API", () => {
	it("lists definitions and retires an unused one", async () => {
		const id = await unusedDefinition();
		const list = await app.inject({ method: "GET", url: "/workflows", headers: asOperator });
		expect(list.statusCode).toBe(200);
		const listed = DefinitionList.parse(list.json()).definitions.find((d) => d.id === id);
		expect(listed).toMatchObject({ runCount: 0, retiredAt: null, retireBlocker: null });

		const res = await retire(id);
		expect(res.statusCode, res.body).toBe(200);
		expect(DefinitionSummary.parse(res.json()).retiredAt).not.toBeNull();
	});

	it("answers 401, 403, 404, 409 and 400 where they apply", async () => {
		const id = await unusedDefinition();
		const cases: [string, Promise<{ statusCode: number }>, number][] = [
			["anonymous", retire(id, {}), 401],
			["a worker", retire(id, { "x-test-actor": "worker" }), 403],
			["an unknown id", retire("00000000-0000-4000-8000-000000000000"), 404],
			["a malformed id", retire("not-a-uuid"), 400],
		];
		for (const [what, call, status] of cases) expect((await call).statusCode, what).toBe(status);
		expect((await retire(id)).statusCode).toBe(200);
		expect((await retire(id)).statusCode).toBe(409);
	});
});
