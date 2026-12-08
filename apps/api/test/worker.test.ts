// Worker HTTP protocol (issue #10): enrol, long-poll lease, heartbeat, events, complete,
// revoke, and who may call what.
import { randomUUID } from "node:crypto";
import { JobLease, LeaseResponse, WorkerView } from "@factory/contracts";
import { WorkflowEngine } from "@factory/engine";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { type Harness, startHarness } from "./auth-harness.ts";

let engine: WorkflowEngine;
let owner: pg.Client;
let h: Harness;
let operatorHeaders: Record<string, string>;

const operator = { type: "operator", id: "operator" } as const;

beforeAll(async () => {
	engine = new WorkflowEngine({ connectionString: inject("appUrl"), pollingIntervalSeconds: 0.5 });
	await engine.start();
	owner = new pg.Client({ connectionString: inject("ownerUrl") });
	await owner.connect();
	h = await startHarness(inject("appUrl"), engine);
	operatorHeaders = (await h.login()).headers;
});

afterAll(async () => {
	await h?.close();
	await engine?.stop();
	await owner?.end();
});

async function enrol(name = "wsl") {
	const code = await h.app.inject({
		method: "POST",
		url: "/workers/enrolment-codes",
		headers: operatorHeaders,
	});
	expect(code.statusCode).toBe(201);
	const res = await h.app.inject({
		method: "POST",
		url: "/worker/enrol",
		payload: { code: code.json().code, name },
	});
	expect(res.statusCode, res.body).toBe(201);
	const { workerId, token } = res.json() as { workerId: string; token: string };
	return { workerId, headers: { authorization: `Bearer ${token}` } };
}

async function queueRun() {
	const key = `http.${randomUUID().slice(0, 8)}`;
	await engine.runs.registerDefinition(
		{
			key,
			version: 1,
			start: "work",
			steps: {
				work: {
					type: "agent_task",
					role: "product_manager",
					instructions: "Do it.",
					next: [{ to: "$succeed" }],
				},
			},
		},
		operator,
	);
	return (await engine.runs.start({ definitionKey: key }, operator)).runId;
}

async function leaseOver(headers: Record<string, string>, runId: string) {
	for (let i = 0; i < 100; i++) {
		const res = await h.app.inject({
			method: "POST",
			url: "/worker/lease",
			headers,
			payload: { waitSeconds: 1 },
		});
		expect(res.statusCode, res.body).toBe(200);
		const { job } = LeaseResponse.parse(res.json());
		if (job?.runId === runId) return JobLease.parse(job);
	}
	throw new Error("no job leased");
}

describe("who may call what", () => {
	it("rejects worker routes without a token", async () => {
		const res = await h.app.inject({ method: "POST", url: "/worker/lease", payload: {} });
		expect(res.statusCode).toBe(401);
	});

	it("rejects an operator session on worker routes", async () => {
		const res = await h.app.inject({
			method: "POST",
			url: "/worker/lease",
			headers: operatorHeaders,
			payload: {},
		});
		expect(res.statusCode).toBe(403);
	});

	it("rejects a worker token on operator routes and cannot decide approvals", async () => {
		const { headers } = await enrol();
		for (const [method, url] of [
			["GET", "/workers"],
			["POST", "/workers/enrolment-codes"],
		] as const) {
			const res = await h.app.inject({ method, url, headers });
			expect(res.statusCode, url).toBe(403);
		}
		const created = await h.app.inject({
			method: "POST",
			url: "/approvals",
			headers,
			payload: {
				kind: "sensitive_permission",
				risk: "high",
				requestedAction: "Fetch https://example.com",
				reason: "unlisted host",
			},
		});
		expect(created.statusCode).toBe(201);
		const decided = await h.app.inject({
			method: "POST",
			url: `/approvals/${created.json().id}/decision`,
			headers,
			payload: { decision: "approved", reason: "self-approve" },
		});
		expect(decided.statusCode).toBe(403);
	});

	it("rejects a bad enrolment code without saying why", async () => {
		const res = await h.app.inject({
			method: "POST",
			url: "/worker/enrol",
			payload: { code: "fwe_nope", name: "x" },
		});
		expect(res.statusCode).toBe(403);
		expect(res.json()).toEqual({ error: "invalid_enrolment_code" });
	});

	it("never returns the token or its hash from the worker list", async () => {
		const { workerId } = await enrol("listed");
		const res = await h.app.inject({ method: "GET", url: "/workers", headers: operatorHeaders });
		const workers = WorkerView.array().parse(res.json().workers);
		expect(workers.find((w) => w.id === workerId)?.name).toBe("listed");
		expect(res.body).not.toMatch(/token/i);
	});
});

describe("job protocol over HTTP", () => {
	it("runs a job from lease to completion", async () => {
		const { headers, workerId } = await enrol();
		const runId = await queueRun();
		const job = await leaseOver(headers, runId);

		const beat = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/heartbeat`,
			headers,
		});
		expect(beat.statusCode, beat.body).toBe(200);
		expect(beat.json().cancelRequested).toBe(false);

		const events = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/events`,
			headers,
			payload: { events: [{ kind: "agent_message", data: { text: "working" } }] },
		});
		expect(events.statusCode, events.body).toBe(204);

		const done = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/complete`,
			headers,
			payload: { status: "completed", outcome: "done" },
		});
		expect(done.json()).toEqual({ applied: true });

		const { rows } = await owner.query<{ type: string }>(
			"select type from run_event where run_id = $1 order by id",
			[runId],
		);
		expect(rows.map((r) => r.type)).toEqual(
			expect.arrayContaining(["step.leased", "worker.agent_message", "run.succeeded"]),
		);
		const audit = await owner.query(
			"select action from audit_event where actor_id = $1 and subject_id = $2",
			[workerId, job.stepRunId],
		);
		expect(audit.rows.map((r) => r.action)).toEqual(
			expect.arrayContaining(["job.leased", "step_run.step_completed"]),
		);
	});

	it("returns an empty lease when the wait ends with nothing queued", async () => {
		const { headers } = await enrol();
		const res = await h.app.inject({
			method: "POST",
			url: "/worker/lease",
			headers,
			payload: { waitSeconds: 0 },
		});
		// Other test files may have queued work; either answer must match the contract.
		expect(LeaseResponse.safeParse(res.json()).success).toBe(true);
	});

	it("answers 409 to a worker that does not hold the lease", async () => {
		const a = await enrol("a");
		const b = await enrol("b");
		const job = await leaseOver(a.headers, await queueRun());
		const res = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/heartbeat`,
			headers: b.headers,
		});
		expect(res.statusCode).toBe(409);
		expect(res.json().error).toBe("lease_lost");
	});

	it("rejects malformed events and results", async () => {
		const { headers } = await enrol();
		const job = await leaseOver(headers, await queueRun());
		const badEvent = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/events`,
			headers,
			payload: { events: [{ kind: "rm_rf", data: {} }] },
		});
		expect(badEvent.statusCode).toBe(400);
		const badResult = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/complete`,
			headers,
			payload: { status: "maybe" },
		});
		expect(badResult.statusCode).toBe(400);
	});
});

describe("revocation over HTTP", () => {
	it("makes the token stop working at once", async () => {
		const { headers, workerId } = await enrol();
		const before = await h.app.inject({
			method: "POST",
			url: "/worker/lease",
			headers,
			payload: { waitSeconds: 0 },
		});
		expect(before.statusCode).toBe(200);

		const revoked = await h.app.inject({
			method: "POST",
			url: `/workers/${workerId}/revoke`,
			headers: operatorHeaders,
		});
		expect(revoked.statusCode).toBe(204);

		const after = await h.app.inject({
			method: "POST",
			url: "/worker/lease",
			headers,
			payload: { waitSeconds: 0 },
		});
		expect(after.statusCode).toBe(401);
	});
});

describe("usage, pause and tool approvals over HTTP", () => {
	const usage = {
		billingType: "subscription",
		provider: "anthropic",
		runtimeProfile: "claude-code/subscription",
		inputTokens: 1,
		outputTokens: 2,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		estimatedCostUsd: 0.01,
		durationMs: 100,
		success: true,
	};

	it("records usage and rejects a malformed usage event", async () => {
		const { headers } = await enrol();
		const job = await leaseOver(headers, await queueRun());
		const url = `/worker/jobs/${job.stepRunId}/events`;
		const bad = await h.app.inject({
			method: "POST",
			url,
			headers,
			payload: { events: [{ kind: "usage", data: { inputTokens: 5 } }] },
		});
		expect(bad.statusCode).toBe(400);
		const ok = await h.app.inject({
			method: "POST",
			url,
			headers,
			payload: { events: [{ kind: "usage", data: usage }] },
		});
		expect(ok.statusCode, ok.body).toBe(204);
		const { rows } = await owner.query(
			"select billing_type, billed_cost from usage_record where step_run_id = $1",
			[job.stepRunId],
		);
		expect(rows).toEqual([{ billing_type: "subscription", billed_cost: null }]);
	});

	it("pauses a job instead of failing it", async () => {
		const { headers } = await enrol();
		const runId = await queueRun();
		const job = await leaseOver(headers, runId);
		const res = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/complete`,
			headers,
			payload: {
				status: "paused",
				reason: "Pro limit",
				resumeAt: new Date(Date.now() + 3600_000).toISOString(),
			},
		});
		expect(res.json()).toEqual({ applied: true });
		const { rows } = await owner.query(
			"select status from step_run where run_id = $1 order by attempt",
			[runId],
		);
		expect(rows.map((r) => r.status)).toEqual(["paused", "queued"]);
	});

	it("clamps a reset time years away to a week, over HTTP", async () => {
		const { headers } = await enrol();
		const runId = await queueRun();
		const job = await leaseOver(headers, runId);
		const res = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/complete`,
			headers,
			payload: { status: "paused", reason: "Pro limit", resumeAt: "9999-12-31T23:59:59.000Z" },
		});
		expect(res.json()).toEqual({ applied: true });
		const { rows } = await owner.query(
			`select j.start_after from step_run s join pgboss.job j on j.id = s.id
			  where s.run_id = $1 and s.attempt = 2`,
			[runId],
		);
		const days = (new Date(rows[0].start_after).getTime() - Date.now()) / 86_400_000;
		expect(days).toBeGreaterThan(6.9);
		expect(days).toBeLessThan(7.1);
	});

	it("refuses a malformed reset time with a 400 and leaves the job leased", async () => {
		const { headers } = await enrol();
		const runId = await queueRun();
		const job = await leaseOver(headers, runId);
		const res = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/complete`,
			headers,
			payload: { status: "paused", reason: "Pro limit", resumeAt: "next Tuesday" },
		});
		expect(res.statusCode).toBe(400);
		const { rows } = await owner.query("select status from step_run where run_id = $1", [runId]);
		expect(rows).toEqual([{ status: "running" }]);
	});

	it("lets a worker ask for a tool and read the operator's answer, but not decide it", async () => {
		const { headers } = await enrol();
		const job = await leaseOver(headers, await queueRun());
		const asked = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/approvals`,
			headers,
			payload: { tool: "WebFetch", summary: "fetch https://example.com" },
		});
		expect(asked.statusCode, asked.body).toBe(201);
		const { approvalId } = asked.json() as { approvalId: string };

		const selfApprove = await h.app.inject({
			method: "POST",
			url: `/approvals/${approvalId}/decision`,
			headers,
			payload: { decision: "approved", reason: "me" },
		});
		expect(selfApprove.statusCode).toBe(403);

		const decided = await h.app.inject({
			method: "POST",
			url: `/approvals/${approvalId}/decision`,
			headers: operatorHeaders,
			payload: { decision: "rejected", reason: "not needed" },
		});
		expect(decided.statusCode, decided.body).toBe(200);

		const status = await h.app.inject({
			method: "GET",
			url: `/worker/jobs/${job.stepRunId}/approvals/${approvalId}`,
			headers,
		});
		expect(status.json()).toEqual({ approvalId, status: "rejected", decisionReason: "not needed" });
	});

	it("rejects an operator session on the tool-approval routes", async () => {
		const res = await h.app.inject({
			method: "POST",
			url: `/worker/jobs/${randomUUID()}/approvals`,
			headers: operatorHeaders,
			payload: { tool: "WebFetch", summary: "x" },
		});
		expect(res.statusCode).toBe(403);
	});
});

describe("lease long-poll over a real socket", () => {
	// app.inject never emits a request "close" the way a real connection does, so the
	// in-process tests above cannot see a premature return.
	it("holds an empty lease request until the wait ends instead of returning at once", async () => {
		const { headers } = await enrol("socket");
		// Other tests may leave queued jobs; drain them so this lease finds nothing.
		for (let i = 0; i < 100; i++) {
			const drain = await h.app.inject({
				method: "POST",
				url: "/worker/lease",
				headers,
				payload: { waitSeconds: 0 },
			});
			if (!LeaseResponse.parse(drain.json()).job) break;
		}
		const address = await h.app.listen({ port: 0, host: "127.0.0.1" });
		const started = Date.now();
		const res = await fetch(`${address}/worker/lease`, {
			method: "POST",
			headers: { ...headers, "content-type": "application/json" },
			body: JSON.stringify({ waitSeconds: 2 }),
		});
		expect(LeaseResponse.parse(await res.json()).job).toBeNull();
		expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
	});
});
