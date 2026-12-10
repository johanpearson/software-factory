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
	headers?: Headers;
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
	// POST /settings/worker below sets a real limit; later files expect the lifted one.
	await owner?.query("update worker_settings set concurrency = 1000");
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

const OPERATOR = { type: "operator", id: "operator" } as const;
type Headers = Record<string, string>;

async function enrolWorker(operatorHeaders: Headers, name: string) {
	const code = await h.app.inject({
		method: "POST",
		url: "/workers/enrolment-codes",
		headers: operatorHeaders,
	});
	const enrolled = await h.app.inject({
		method: "POST",
		url: "/worker/enrol",
		payload: { code: code.json().code, name },
	});
	return enrolled.json() as { workerId: string; token: string };
}

/** Registers a one-step agent workflow under a fresh key. */
async function registerWork(): Promise<string> {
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
		OPERATOR,
	);
	return key;
}

async function startRun(): Promise<string> {
	const key = await registerWork();
	return (await engine.runs.start({ definitionKey: key }, OPERATOR)).runId;
}

/** A job leased to a freshly enrolled worker, with that worker's credentials. */
async function leasedJob(operatorHeaders: Headers, name: string) {
	const worker = await enrolWorker(operatorHeaders, name);
	const runId = await startRun();
	for (let i = 0; i < 100; i++) {
		const job = await engine.workers.leaseJob(worker.workerId);
		if (job?.runId === runId) {
			return { stepRunId: job.stepRunId, headers: { authorization: `Bearer ${worker.token}` } };
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error("job was never queued");
}

const operatorCall = (url: string, payload?: unknown): Call => ({
	url,
	payload,
	authenticated: true,
});

const CASES: Record<string, (headers: Headers) => Promise<Call>> = {
	"POST /auth/login": async () => ({
		url: "/auth/login",
		payload: { password: PASSWORD, totpCode: h.clock.freshCode() },
		authenticated: false,
	}),
	"POST /auth/logout": async () => operatorCall("/auth/logout"),
	"POST /approvals": async () => operatorCall("/approvals", newApproval),
	"POST /workers/enrolment-codes": async () => operatorCall("/workers/enrolment-codes"),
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
		const { workerId } = await enrolWorker(headers, "to-revoke");
		return operatorCall(`/workers/${workerId}/revoke`);
	},
	"POST /worker/jobs/:id/complete": async (headers) => {
		const job = await leasedJob(headers, "completer");
		return {
			url: `/worker/jobs/${job.stepRunId}/complete`,
			payload: { status: "completed", outcome: "done" },
			authenticated: false,
			headers: job.headers,
		};
	},
	"POST /worker/jobs/:id/approvals": async (headers) => {
		const job = await leasedJob(headers, "asker");
		return {
			url: `/worker/jobs/${job.stepRunId}/approvals`,
			payload: { tool: "WebFetch", summary: "fetch https://example.com" },
			authenticated: false,
			headers: job.headers,
		};
	},
	"POST /runs": async () => operatorCall("/runs", { definitionKey: await registerWork() }),
	"POST /runs/:id/archive": async () => {
		const runId = await startRun();
		// Only a finished run can be archived; no worker is running here, so finish it directly.
		await owner.query("update workflow_run set status = 'succeeded' where id = $1", [runId]);
		return operatorCall(`/runs/${runId}/archive`);
	},
	"POST /workflows/:id/retire": async () => {
		const key = await registerWork();
		const unused = (await engine.definitions.list()).find((d) => d.key === key);
		return operatorCall(`/workflows/${unused?.id}/retire`);
	},
	"POST /ideas": async () => operatorCall("/ideas", { title: "Audit me" }),
	"POST /ideas/:id": async (headers) =>
		operatorCall(`/ideas/${await createIdea(headers)}`, { title: "Edited" }),
	"POST /ideas/:id/archive": async (headers) =>
		operatorCall(`/ideas/${await createIdea(headers)}/archive`),
	"POST /ideas/:id/assessment": async (headers) => {
		await registerShippedWorkflows(engine, OPERATOR);
		return operatorCall(`/ideas/${await createIdea(headers)}/assessment`);
	},
	"POST /ideas/:id/promote": async (headers) => {
		const ideaId = await createIdea(headers);
		await owner.query("update idea set status = 'accepted' where id = $1", [ideaId]);
		return operatorCall(`/ideas/${ideaId}/promote`, { name: "Audit product" });
	},
	"POST /products/:id/define": async (headers) => {
		await registerShippedWorkflows(engine, OPERATOR);
		const ideaId = await createIdea(headers);
		await owner.query("update idea set status = 'accepted' where id = $1", [ideaId]);
		const product = await engine.products.promote(
			{ ideaId, input: { name: "Audit product" }, repo: "operator/incubator" },
			OPERATOR,
		);
		return operatorCall(`/products/${product.id}/define`);
	},
	"POST /settings/worker": async () =>
		operatorCall("/settings/worker", { concurrency: 2, quietHours: null }),
	"POST /approvals/:id/decision": async (headers) => {
		const created = await h.app.inject({
			method: "POST",
			url: "/approvals",
			headers,
			payload: newApproval,
		});
		return operatorCall(`/approvals/${created.json().id}/decision`, {
			decision: "approved",
			reason: "Known host",
		});
	},
};

async function createIdea(headers: Headers): Promise<string> {
	const created = await h.app.inject({
		method: "POST",
		url: "/ideas",
		headers,
		payload: { title: "Audit me" },
	});
	return created.json().id;
}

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
