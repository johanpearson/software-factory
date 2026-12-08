import { IdeaView, StartAssessmentResponse } from "@factory/contracts";
import { type Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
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
let app: FastifyInstance;

beforeAll(async () => {
	engine = new WorkflowEngine({ connectionString: inject("appUrl"), pollingIntervalSeconds: 0.5 });
	await engine.start();
	app = buildApp({ engine, auth });
	await registerShippedWorkflows(engine, operator);
});

afterAll(async () => {
	await app?.close();
	await engine?.stop();
});

const asOperator = { "x-test-actor": "operator" };
const asWorker = { "x-test-actor": "worker" };
const missing = "00000000-0000-4000-8000-000000000000";

const postIdea = async (headers: Record<string, string>, payload: object) =>
	await app.inject({ method: "POST", url: "/ideas", headers, payload });

async function create(payload: object = { title: "Tidy inbox" }) {
	const res = await postIdea(asOperator, payload);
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
			const res = await postIdea(asOperator, payload);
			expect(res.statusCode, JSON.stringify(payload)).toBe(400);
		}
		const bad = await app.inject({ method: "GET", url: "/ideas?status=nope", headers: asOperator });
		expect(bad.statusCode).toBe(400);
		const none = await app.inject({ method: "GET", url: `/ideas/${missing}`, headers: asOperator });
		expect(none.statusCode).toBe(404);
	});

	it("answers 403 to a worker on writes", async () => {
		for (const [url, payload] of [
			["/ideas", { title: "x" }],
			[`/ideas/${missing}/assessment`, undefined],
		] as const) {
			const res = await app.inject({ method: "POST", url, headers: asWorker, payload });
			expect(res.statusCode, url).toBe(403);
		}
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

describe("ideas API: edit, archive and filter", () => {
	const post = (url: string, payload?: object, headers = asOperator) =>
		app.inject({ method: "POST", url, headers, payload });
	const listIds = async (query: string) =>
		(
			(await app.inject({ method: "GET", url: `/ideas?${query}`, headers: asOperator })).json() as {
				ideas: { id: string }[];
			}
		).ideas.map((i) => i.id);

	it("edits a captured idea and refuses an empty, unknown-field or worker edit", async () => {
		const idea = await create();
		const res = await post(`/ideas/${idea.id}`, { title: "Renamed", tags: ["a"] });
		expect(res.statusCode, res.body).toBe(200);
		expect(IdeaView.parse(res.json())).toMatchObject({ title: "Renamed", tags: ["a"] });

		for (const bad of [{}, { status: "accepted" }, { title: " " }]) {
			expect((await post(`/ideas/${idea.id}`, bad)).statusCode, JSON.stringify(bad)).toBe(400);
		}
	});

	it("answers 403 to a worker and 404 for an unknown idea when editing", async () => {
		const idea = await create();
		expect((await post(`/ideas/${idea.id}`, { title: "x" }, asWorker)).statusCode).toBe(403);
		expect((await post(`/ideas/${missing}`, { title: "x" })).statusCode).toBe(404);
	});

	it("answers 409 when editing an idea whose assessment has started", async () => {
		const idea = await create();
		await post(`/ideas/${idea.id}/assessment`);
		expect((await post(`/ideas/${idea.id}`, { title: "Too late" })).statusCode).toBe(409);
	});

	it("archives an idea, hides it by default and shows it with archived=show", async () => {
		const idea = await create();
		const res = await post(`/ideas/${idea.id}/archive`);
		expect(res.json()).toEqual({ applied: true });
		expect(await listIds("archived=hide&limit=200")).not.toContain(idea.id);
		expect(await listIds("limit=200")).not.toContain(idea.id);
		expect(await listIds("archived=show&limit=200")).toContain(idea.id);
		expect((await post(`/ideas/${idea.id}/archive`)).json()).toMatchObject({ applied: false });
	});

	it("answers 409 for an assessing idea, 403 for a worker, 404 for an unknown idea", async () => {
		const idea = await create();
		await post(`/ideas/${idea.id}/assessment`);
		expect((await post(`/ideas/${idea.id}/archive`)).statusCode).toBe(409);
		expect((await post(`/ideas/${idea.id}/archive`, undefined, asWorker)).statusCode).toBe(403);
		expect((await post(`/ideas/${missing}/archive`)).statusCode).toBe(404);
	});

	it("filters by status and rejects an unknown archived value", async () => {
		const idea = await create();
		expect(await listIds("status=captured&limit=200")).toContain(idea.id);
		expect(await listIds("status=accepted&limit=200")).not.toContain(idea.id);
		const bad = await app.inject({
			method: "GET",
			url: "/ideas?archived=maybe",
			headers: asOperator,
		});
		expect(bad.statusCode).toBe(400);
	});
});
