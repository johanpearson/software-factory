import { RunDetail, RunSummary, StartRunResponse } from "@factory/contracts";
import { type Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { AuthModule } from "../src/auth/index.ts";

const operator: Actor = { type: "operator", id: "operator" };
// Login is covered in auth.test.ts; here a header picks the caller.
const worker: Actor = { type: "worker", id: "11111111-1111-4111-8111-111111111111" };
const auth: AuthModule = {
	authenticate: async (req) =>
		req.headers["x-test-actor"] === "operator"
			? { actor: operator, credential: { kind: "token" } }
			: req.headers["x-test-actor"] === "worker"
				? { actor: worker, credential: { kind: "token" } }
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
		await engine.runs.registerDefinition(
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
							{ when: { outcome: "rejected" }, to: "$reject" },
						],
					},
				},
			},
			operator,
		);
		const { runId } = await engine.runs.start({ definitionKey: key }, operator);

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

	describe("POST /runs", () => {
		async function register(): Promise<string> {
			const key = `test.start-run.${Date.now()}`;
			await engine.runs.registerDefinition(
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
							next: [{ to: "$succeed" }],
						},
					},
				},
				operator,
			);
			return key;
		}

		it("starts a run and returns its id (the audit event is covered in audit-coverage.test.ts)", async () => {
			const key = await register();
			const res = await app.inject({
				method: "POST",
				url: "/runs",
				headers: asOperator,
				payload: { definitionKey: key, context: { ideaId: "idea-1" } },
			});
			expect(res.statusCode, res.body).toBe(201);
			const { runId } = StartRunResponse.parse(res.json());
			const detail = await app.inject({
				method: "GET",
				url: `/runs/${runId}`,
				headers: asOperator,
			});
			expect(RunDetail.parse(detail.json()).run.status).toBe("waiting_approval");
		});

		it("answers 404 for an unknown definition or version", async () => {
			const key = await register();
			for (const payload of [
				{ definitionKey: "no.such.definition" },
				{ definitionKey: key, version: 99 },
			]) {
				const res = await app.inject({
					method: "POST",
					url: "/runs",
					headers: asOperator,
					payload,
				});
				expect(res.statusCode, JSON.stringify(payload)).toBe(404);
			}
		});

		it("answers 400 for a bad body", async () => {
			for (const payload of [
				{},
				{ definitionKey: "" },
				{ definitionKey: "x", extra: 1 },
				{ definitionKey: "x", version: 0 },
			]) {
				const res = await app.inject({
					method: "POST",
					url: "/runs",
					headers: asOperator,
					payload,
				});
				expect(res.statusCode, JSON.stringify(payload)).toBe(400);
			}
		});

		it("answers 401 without an actor and 403 to a worker", async () => {
			const payload = { definitionKey: "x" };
			expect((await app.inject({ method: "POST", url: "/runs", payload })).statusCode).toBe(401);
			const res = await app.inject({
				method: "POST",
				url: "/runs",
				headers: { "x-test-actor": "worker" },
				payload,
			});
			expect(res.statusCode).toBe(403);
		});
	});
});

describe("archiving runs (#56)", () => {
	async function startGateRun(): Promise<string> {
		const key = `test.archive-api.${Math.random().toString(36).slice(2, 10)}`;
		await engine.runs.registerDefinition(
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
						next: [{ to: "$succeed" }],
					},
				},
			},
			operator,
		);
		return (await engine.runs.start({ definitionKey: key }, operator)).runId;
	}

	const listIds = async (query: string) => {
		const res = await app.inject({ method: "GET", url: `/runs?${query}`, headers: asOperator });
		expect(res.statusCode, res.body).toBe(200);
		return (res.json() as { runs: { id: string }[] }).runs.map((r) => r.id);
	};

	it("archives a finished run: hidden by default, listed with archived=show", async () => {
		const runId = await startGateRun();
		await engine.runs.cancel(runId, "test", operator);

		const res = await app.inject({
			method: "POST",
			url: `/runs/${runId}/archive`,
			headers: asOperator,
		});
		expect(res.statusCode, res.body).toBe(200);
		expect(res.json()).toEqual({ applied: true });

		expect(await listIds("limit=200")).not.toContain(runId);
		expect(await listIds("archived=hide&limit=200")).not.toContain(runId);
		expect(await listIds("archived=show&limit=200")).toContain(runId);

		const again = await app.inject({
			method: "POST",
			url: `/runs/${runId}/archive`,
			headers: asOperator,
		});
		expect(again.statusCode).toBe(200);
		expect(again.json()).toMatchObject({ applied: false });
	});

	it("answers 409 for a run that is still active", async () => {
		const runId = await startGateRun();
		const res = await app.inject({
			method: "POST",
			url: `/runs/${runId}/archive`,
			headers: asOperator,
		});
		expect(res.statusCode).toBe(409);
		expect(await listIds("limit=200")).toContain(runId);
	});

	it("answers 401 without an actor, 403 for a worker, 404 for an unknown run, 400 for a bad id", async () => {
		const runId = await startGateRun();
		const post = (url: string, headers?: Record<string, string>) =>
			app.inject({ method: "POST", url, headers });
		expect((await post(`/runs/${runId}/archive`)).statusCode).toBe(401);
		expect((await post(`/runs/${runId}/archive`, { "x-test-actor": "worker" })).statusCode).toBe(
			403,
		);
		expect((await post(`/runs/${missing}/archive`, asOperator)).statusCode).toBe(404);
		expect((await post("/runs/not-a-uuid/archive", asOperator)).statusCode).toBe(400);
	});

	it("rejects an unknown archived value", async () => {
		const res = await app.inject({
			method: "GET",
			url: "/runs?archived=maybe",
			headers: asOperator,
		});
		expect(res.statusCode).toBe(400);
	});
});
