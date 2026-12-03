import { WorkflowEngine } from "@factory/engine";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { type Harness, PASSWORD, startHarness } from "./auth-harness.ts";

// CLAUDE.md: every mutating API call writes an audit_event in the same transaction.
// A route that is not listed here fails the first test, so adding a mutating route forces
// whoever adds it to show its audit event.
type Call = { url: string; payload: unknown; authenticated: boolean };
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
		expect(Object.keys(CASES).sort()).toEqual(mutating);
	});

	for (const [route, build] of Object.entries(CASES)) {
		it(`${route} writes an audit event`, async () => {
			const login = await h.login();
			const call = await build(login.headers);
			const before = await auditCount();
			const res = await h.app.inject({
				method: route.split(" ")[0] as "POST",
				url: call.url,
				headers: call.authenticated ? login.headers : {},
				payload: call.payload as object | undefined,
			});
			expect(res.statusCode, res.body).toBeLessThan(300);
			expect(await auditCount()).toBeGreaterThan(before);
		});
	}
});
