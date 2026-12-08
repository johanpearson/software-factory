import { randomUUID } from "node:crypto";
import { WorkflowEngine } from "@factory/engine";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { type Harness, PASSWORD, startHarness } from "./auth-harness.ts";
import { registerShippedWorkflows } from "./shipped-workflows.ts";

// CLAUDE.md: every mutating API call writes an audit_event in the same transaction.
// A route that is not listed here fails the first test, so adding a mutating route forces
// whoever adds it to show its audit event.
type Call = {
	url: string;
	payload: unknown;
	authenticated: boolean;
	/** Replaces the operator's headers, for routes called with a worker token. */
	headers?: Record<string, string>;
};
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

let engine: WorkflowEngine;
let owner: pg.Client;
let h: Harness;

beforeAll(async () => {
	engine = new WorkflowEngine({ connectionString: inject("appUrl"), pollingIntervalSeconds: 0.5 });
	await engine.start();
	owner = new pg.Client({ connectionString: inject("ownerUrl") });
	await owner.connect();
	h = await startHarness(inject("appUrl"), engine);
});

afterAll(async () => {
	await h?.close();
	await engine?.stop();
	await owner?.end();
});

const newApproval = {
	kind: "sensitive_permission",
	risk: "high",
	requestedAction: "Fetch https://example.com",
	reason: "Agent asked for an unlisted host",
};

// Worker routes that change only lease state or append to run_event, which is already
// append-only. Auditing each heartbeat or event batch would bury the audit log; the grant, the
// result and every expiry are audited instead. A listed route must prove it is exempt for this
// reason: it writes a run_event or lease row and no more.
const EXEMPT = new Set([
	"POST /worker/lease", // audited when a job is granted (covered in worker.test.ts)
	"POST /worker/jobs/:id/heartbeat",
	"POST /worker/jobs/:id/events",
]);

const CASES: Record<string, (headers: Record<string, string>) => Promise<Call>> = {
	"POST /auth/login": async () => ({
		url: "/auth/login",
		payload: { password: PASSWORD, totpCode: h.clock.freshCode() },
		authenticated: false,
	}),
	"POST /auth/logout": async () => ({
		url: "/auth/logout",
		payload: undefined,
		authenticated: true,
	}),
	"POST /approvals": async () => ({
		url: "/approvals",
		payload: newApproval,
		authenticated: true,
	}),
	"POST /workers/enrolment-codes": async () => ({
		url: "/workers/enrolment-codes",
		payload: undefined,
		authenticated: true,
	}),
	"POST /worker/enrol": async (headers) => {
		const code = await h.app.inject({
			method: "POST",
			url: "/workers/enrolment-codes",
			headers,
		});
		return {
			url: "/worker/enrol",
			payload: { code: code.json().code, name: "audit-worker" },
			authenticated: false,
		};
	},
	"POST /workers/:id/revoke": async (headers) => {
		const code = await h.app.inject({ method: "POST", url: "/workers/enrolment-codes", headers });
		const enrolled = await h.app.inject({
			method: "POST",
			url: "/worker/enrol",
			payload: { code: code.json().code, name: "to-revoke" },
		});
		return {
			url: `/workers/${enrolled.json().workerId}/revoke`,
			payload: undefined,
			authenticated: true,
		};
	},
	"POST /worker/jobs/:id/complete": async (headers) => {
		const code = await h.app.inject({ method: "POST", url: "/workers/enrolment-codes", headers });
		const enrolled = await h.app.inject({
			method: "POST",
			url: "/worker/enrol",
			payload: { code: code.json().code, name: "completer" },
		});
		const key = `audit.${randomUUID().slice(0, 8)}`;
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
			{ type: "operator", id: "operator" },
		);
		const { runId } = await engine.runs.start(
			{ definitionKey: key },
			{ type: "operator", id: "operator" },
		);
		let stepRunId: string | undefined;
		for (let i = 0; i < 100 && !stepRunId; i++) {
			const job = await engine.workers.leaseJob(enrolled.json().workerId);
			if (job?.runId === runId) stepRunId = job.stepRunId;
			else await new Promise((r) => setTimeout(r, 100));
		}
		if (!stepRunId) throw new Error("job was never queued");
		return {
			url: `/worker/jobs/${stepRunId}/complete`,
			payload: { status: "completed", outcome: "done" },
			authenticated: false,
			headers: { authorization: `Bearer ${enrolled.json().token}` },
		};
	},
	"POST /worker/jobs/:id/approvals": async (headers) => {
		const code = await h.app.inject({ method: "POST", url: "/workers/enrolment-codes", headers });
		const enrolled = await h.app.inject({
			method: "POST",
			url: "/worker/enrol",
			payload: { code: code.json().code, name: "asker" },
		});
		const key = `audit.${randomUUID().slice(0, 8)}`;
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
			{ type: "operator", id: "operator" },
		);
		const { runId } = await engine.runs.start(
			{ definitionKey: key },
			{ type: "operator", id: "operator" },
		);
		let stepRunId: string | undefined;
		for (let i = 0; i < 100 && !stepRunId; i++) {
			const job = await engine.workers.leaseJob(enrolled.json().workerId);
			if (job?.runId === runId) stepRunId = job.stepRunId;
			else await new Promise((r) => setTimeout(r, 100));
		}
		if (!stepRunId) throw new Error("job was never queued");
		return {
			url: `/worker/jobs/${stepRunId}/approvals`,
			payload: { tool: "WebFetch", summary: "fetch https://example.com" },
			authenticated: false,
			headers: { authorization: `Bearer ${enrolled.json().token}` },
		};
	},
	"POST /runs": async () => {
		const key = `audit.${randomUUID().slice(0, 8)}`;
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
			{ type: "operator", id: "operator" },
		);
		return { url: "/runs", payload: { definitionKey: key }, authenticated: true };
	},
	"POST /runs/:id/archive": async () => {
		const key = `audit.${randomUUID().slice(0, 8)}`;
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
			{ type: "operator", id: "operator" },
		);
		const { runId } = await engine.runs.start(
			{ definitionKey: key },
			{ type: "operator", id: "operator" },
		);
		// Only a finished run can be archived; no worker is running here, so finish it directly.
		await owner.query("update workflow_run set status = 'succeeded' where id = $1", [runId]);
		return { url: `/runs/${runId}/archive`, payload: undefined, authenticated: true };
	},
	"POST /ideas": async () => ({
		url: "/ideas",
		payload: { title: "Audit me" },
		authenticated: true,
	}),
	"POST /ideas/:id/assessment": async (headers) => {
		await registerShippedWorkflows(engine, { type: "operator", id: "operator" });
		const created = await h.app.inject({
			method: "POST",
			url: "/ideas",
			headers,
			payload: { title: "Assess me" },
		});
		return {
			url: `/ideas/${created.json().id}/assessment`,
			payload: undefined,
			authenticated: true,
		};
	},
	"POST /approvals/:id/decision": async (headers) => {
		const created = await h.app.inject({
			method: "POST",
			url: "/approvals",
			headers,
			payload: newApproval,
		});
		return {
			url: `/approvals/${created.json().id}/decision`,
			payload: { decision: "approved", reason: "Known host" },
			authenticated: true,
		};
	},
};

const auditCount = async () =>
	Number((await owner.query("select count(*) as n from audit_event")).rows[0].n);

describe("audit coverage", () => {
	it("has a case for every mutating route", () => {
		const mutating = h.app.routes
			.filter((r) => MUTATING.has(r.method))
			.map((r) => `${r.method} ${r.url}`)
			.sort();
		expect([...Object.keys(CASES), ...EXEMPT].sort()).toEqual(mutating);
	});

	for (const [route, build] of Object.entries(CASES)) {
		it(`${route} writes an audit event`, async () => {
			const login = await h.login();
			const call = await build(login.headers);
			const before = await auditCount();
			const res = await h.app.inject({
				method: route.split(" ")[0] as "POST",
				url: call.url,
				headers: call.headers ?? (call.authenticated ? login.headers : {}),
				payload: call.payload as object | undefined,
			});
			expect(res.statusCode, res.body).toBeLessThan(300);
			expect(await auditCount()).toBeGreaterThan(before);
		});
	}
});
