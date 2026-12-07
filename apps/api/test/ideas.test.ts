import { IdeaView, StartAssessmentResponse } from "@factory/contracts";
import { type Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { AuthModule } from "../src/auth/index.ts";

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
let app: FastifyInstance;

beforeAll(async () => {
	engine = new WorkflowEngine({ connectionString: inject("appUrl"), pollingIntervalSeconds: 0.5 });
	await engine.start();
	app = buildApp({ engine, auth });
	await engine.registerDefinition(
		{
			key: "opportunity.assess",
			version: 1,
			start: "gate",
			steps: {
				gate: {
					type: "approval",
					kind: "stage_gate",
					risk: "low",
					requestedAction: "Approve",
					reason: "Test",
					next: [{ to: "$succeed" }],
				},
			},
		},
		operator,
	);
});

afterAll(async () => {
	await app?.close();
	await engine?.stop();
});

const asOperator = { "x-test-actor": "operator" };
const asWorker = { "x-test-actor": "worker" };
const missing = "00000000-0000-4000-8000-000000000000";

async function create(payload: object = { title: "Tidy inbox" }) {
	const res = await app.inject({ method: "POST", url: "/ideas", headers: asOperator, payload });
	expect(res.statusCode, res.body).toBe(201);
	return IdeaView.parse(res.json());
}

describe("ideas API", () => {
	it("answers 401 without an actor", async () => {
		for (const [method, url] of [
			["GET", "/ideas"],
			["GET", `/ideas/${missing}`],
			["POST", "/ideas"],
			["POST", `/ideas/${missing}/assessment`],
		] as const) {
			const res = await app.inject({ method, url, payload: method === "POST" ? {} : undefined });
			expect(res.statusCode, `${method} ${url}`).toBe(401);
		}
	});

	it("creates with defaults, gets and lists", async () => {
		const idea = await create({ title: "  Tidy inbox  ", tags: ["ops"] });
		expect(idea).toMatchObject({
			title: "Tidy inbox",
			description: "",
			status: "captured",
			tags: ["ops"],
			source: "manual",
		});
		const got = await app.inject({ method: "GET", url: `/ideas/${idea.id}`, headers: asOperator });
		expect(IdeaView.parse(got.json())).toEqual(idea);
		const list = await app.inject({ method: "GET", url: "/ideas?limit=200", headers: asOperator });
		expect((list.json() as { ideas: { id: string }[] }).ideas.map((i) => i.id)).toContain(idea.id);
	});

	it("answers 400 for a bad body or query, and 404 for an unknown idea", async () => {
		for (const payload of [
			{},
			{ title: "" },
			{ title: "x", extra: 1 },
			{ title: "x", tags: [""] },
			{ title: "x", tags: Array.from({ length: 21 }, (_, i) => `t${i}`) },
		]) {
			const res = await app.inject({ method: "POST", url: "/ideas", headers: asOperator, payload });
			expect(res.statusCode, JSON.stringify(payload)).toBe(400);
		}
		const bad = await app.inject({ method: "GET", url: "/ideas?status=nope", headers: asOperator });
		expect(bad.statusCode).toBe(400);
		const none = await app.inject({ method: "GET", url: `/ideas/${missing}`, headers: asOperator });
		expect(none.statusCode).toBe(404);
	});

	it("answers 403 to a worker on writes", async () => {
		const create = await app.inject({
			method: "POST",
			url: "/ideas",
			headers: asWorker,
			payload: { title: "x" },
		});
		expect(create.statusCode).toBe(403);
		const idea = await app.inject({
			method: "POST",
			url: `/ideas/${missing}/assessment`,
			headers: asWorker,
		});
		expect(idea.statusCode).toBe(403);
	});
});

describe("POST /ideas/:id/assessment", () => {
	it("starts a run, moves the idea to assessing and answers 409 the second time", async () => {
		const idea = await create();
		const res = await app.inject({
			method: "POST",
			url: `/ideas/${idea.id}/assessment`,
			headers: asOperator,
		});
		expect(res.statusCode, res.body).toBe(201);
		const { runId } = StartAssessmentResponse.parse(res.json());

		const after = await app.inject({
			method: "GET",
			url: `/ideas/${idea.id}`,
			headers: asOperator,
		});
		expect(IdeaView.parse(after.json())).toMatchObject({
			status: "assessing",
			assessmentRunId: runId,
		});

		const again = await app.inject({
			method: "POST",
			url: `/ideas/${idea.id}/assessment`,
			headers: asOperator,
		});
		expect(again.statusCode).toBe(409);
	});

	it("answers 404 for an unknown idea", async () => {
		const res = await app.inject({
			method: "POST",
			url: `/ideas/${missing}/assessment`,
			headers: asOperator,
		});
		expect(res.statusCode).toBe(404);
	});
});
