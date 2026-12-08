import { ApprovalView, DecideApprovalResponse } from "@factory/contracts";
import { type Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { AuthModule } from "../src/auth/index.ts";

const operator: Actor = { type: "operator", id: "operator" };
const worker: Actor = { type: "worker", id: "w1" };
// These tests are about approvals, not login (see auth.test.ts), so a header picks the caller.
// A "token" credential skips CSRF, like the worker's bearer token will.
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
let owner: pg.Client;

beforeAll(async () => {
	engine = new WorkflowEngine({ connectionString: inject("appUrl"), pollingIntervalSeconds: 0.5 });
	await engine.start();
	app = buildApp({ engine, auth });
	owner = new pg.Client({ connectionString: inject("ownerUrl") });
	await owner.connect();
});

afterAll(async () => {
	await app?.close();
	await engine?.stop();
	await owner?.end();
});

const as = (who: string) => ({ "x-test-actor": who });
const newApproval = {
	kind: "sensitive_permission",
	risk: "high",
	requestedAction: "Fetch https://example.com",
	reason: "Agent asked for an unlisted host",
};

async function create(who = "worker") {
	const res = await app.inject({
		method: "POST",
		url: "/approvals",
		headers: as(who),
		payload: newApproval,
	});
	expect(res.statusCode).toBe(201);
	return ApprovalView.parse(res.json());
}

describe("approvals API", () => {
	it("answers 401 without an actor, on every route", async () => {
		const id = "00000000-0000-4000-8000-000000000000";
		for (const [method, url] of [
			["GET", "/approvals"],
			["GET", `/approvals/${id}`],
			["POST", "/approvals"],
			["POST", `/approvals/${id}/decision`],
		] as const) {
			const res = await app.inject({ method, url, payload: method === "POST" ? {} : undefined });
			expect(res.statusCode, `${method} ${url}`).toBe(401);
		}
	});

	it("creates, lists and fetches an approval", async () => {
		const created = await create();
		const list = await app.inject({
			method: "GET",
			url: "/approvals?status=pending",
			headers: as("operator"),
		});
		expect(list.statusCode).toBe(200);
		expect(list.json().approvals.map((a: { id: string }) => a.id)).toContain(created.id);

		const one = await app.inject({
			method: "GET",
			url: `/approvals/${created.id}`,
			headers: as("operator"),
		});
		expect(ApprovalView.parse(one.json())).toMatchObject({ id: created.id, status: "pending" });
	});

	it("lets the operator decide, with a reason", async () => {
		const created = await create();
		const res = await app.inject({
			method: "POST",
			url: `/approvals/${created.id}/decision`,
			headers: as("operator"),
			payload: { decision: "approved", reason: "Known host" },
		});
		expect(res.statusCode).toBe(200);
		expect(DecideApprovalResponse.parse(res.json())).toMatchObject({
			result: "decided",
			approval: { status: "approved", approver: "operator" },
		});
		const { rows } = await owner.query(
			"select actor_type from audit_event where action = 'approval.decided' and subject_id = $1",
			[created.id],
		);
		expect(rows).toEqual([{ actor_type: "operator" }]);
	});

	it("refuses a worker token: 403, and the approval stays pending", async () => {
		const created = await create();
		const res = await app.inject({
			method: "POST",
			url: `/approvals/${created.id}/decision`,
			headers: as("worker"),
			payload: { decision: "approved", reason: "self-approval" },
		});
		expect(res.statusCode).toBe(403);
		expect((await engine.approvals.get(created.id)).status).toBe("pending");
	});

	it("requires a reason and a valid decision", async () => {
		const created = await create();
		for (const payload of [
			{ decision: "approved" },
			{ decision: "approved", reason: "  " },
			{ decision: "maybe", reason: "x" },
			{ decision: "approved", reason: "x", extra: true },
		]) {
			const res = await app.inject({
				method: "POST",
				url: `/approvals/${created.id}/decision`,
				headers: as("operator"),
				payload,
			});
			expect(res.statusCode, JSON.stringify(payload)).toBe(400);
		}
		expect((await engine.approvals.get(created.id)).status).toBe("pending");
	});

	it("answers 409 for a second decision and 404 for an unknown approval", async () => {
		const created = await create();
		const decide = (id: string, decision: string) =>
			app.inject({
				method: "POST",
				url: `/approvals/${id}/decision`,
				headers: as("operator"),
				payload: { decision, reason: "x" },
			});
		expect((await decide(created.id, "rejected")).statusCode).toBe(200);
		expect((await decide(created.id, "approved")).statusCode).toBe(409);
		expect((await decide("00000000-0000-4000-8000-000000000000", "approved")).statusCode).toBe(404);
	});
});
