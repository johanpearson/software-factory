import { CSRF_HEADER } from "@factory/contracts";
import { WorkflowEngine } from "@factory/engine";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { SESSION_COOKIE } from "../src/auth/index.ts";
import { type Harness, PASSWORD, startHarness } from "./auth-harness.ts";

let engine: WorkflowEngine;
let owner: pg.Client;
const open: Harness[] = [];

beforeAll(async () => {
	engine = new WorkflowEngine({ connectionString: inject("appUrl"), pollingIntervalSeconds: 0.5 });
	await engine.start();
	owner = new pg.Client({ connectionString: inject("ownerUrl") });
	await owner.connect();
});

afterAll(async () => {
	await Promise.all(open.map((h) => h.close()));
	await engine?.stop();
	await owner?.end();
});

async function harness() {
	const h = await startHarness(inject("appUrl"), engine);
	open.push(h);
	return h;
}

const auditActions = async (action: string) =>
	(await owner.query("select actor_type, actor_id from audit_event where action = $1", [action]))
		.rows;

const newApproval = {
	kind: "sensitive_permission",
	risk: "high",
	requestedAction: "Fetch https://example.com",
	reason: "Agent asked for an unlisted host",
};

describe("default-deny", () => {
	it("serves /health without credentials", async () => {
		const h = await harness();
		expect((await h.app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
	});

	it("answers 401 on every other route and on unknown paths", async () => {
		const h = await harness();
		const id = "00000000-0000-4000-8000-000000000000";
		// The other public routes are credential exchanges: login, and enrolment by one-time code.
		const publicUrls = new Set(["/health", "/auth/login", "/worker/enrol"]);
		const routes = h.app.routes.filter((r) => !publicUrls.has(r.url));
		expect(routes.length).toBeGreaterThan(0);
		for (const { method, url } of routes) {
			if (method === "HEAD" || method === "OPTIONS") continue;
			const res = await h.app.inject({
				method: method as "GET" | "POST",
				url: url.replace(":id", id),
				payload: method === "POST" ? {} : undefined,
			});
			expect(res.statusCode, `${method} ${url}`).toBe(401);
		}
		const unknown = await h.app.inject({ method: "GET", url: "/nope" });
		expect(unknown.statusCode).toBe(401);
	});

	it("rejects a made-up session cookie", async () => {
		const h = await harness();
		const res = await h.app.inject({
			method: "GET",
			url: "/approvals",
			headers: { cookie: `${SESSION_COOKIE}=not-a-real-token` },
		});
		expect(res.statusCode).toBe(401);
	});
});

describe("login", () => {
	it("sets a hardened cookie, returns a session view and audits it", async () => {
		const h = await harness();
		const before = (await auditActions("operator.login")).length;
		const login = await h.login();
		expect(login.res.statusCode).toBe(200);
		expect(login.setCookie).toMatch(/HttpOnly/i);
		expect(login.setCookie).toMatch(/SameSite=Strict/i);
		expect(login.setCookie).toMatch(/Path=\//);
		expect(login.session?.actor).toEqual({ type: "operator", id: "operator" });
		expect(login.session?.csrfToken.length).toBeGreaterThan(20);
		expect(await auditActions("operator.login")).toHaveLength(before + 1);
	});

	it("stores only a hash of the session token", async () => {
		const h = await harness();
		const login = await h.login();
		const token = login.cookie.split("=")[1] ?? "";
		const { rows } = await owner.query("select token_hash from operator_session");
		expect(rows.map((r) => r.token_hash)).not.toContain(token);
		expect(JSON.stringify(rows)).not.toContain(token);
	});

	it("gives the same answer for a wrong password and a wrong code, and audits both", async () => {
		const h = await harness();
		const before = (await auditActions("operator.login_failed")).length;
		const badPassword = await h.login({ password: "wrong password entirely" });
		const badCode = await h.login({ totpCode: "000000" });
		for (const attempt of [badPassword, badCode]) {
			expect(attempt.res.statusCode).toBe(401);
			expect(attempt.res.json()).toEqual({ error: "invalid_credentials" });
			expect(attempt.setCookie).toBe("");
		}
		const failed = await auditActions("operator.login_failed");
		expect(failed).toHaveLength(before + 2);
		expect(failed.at(-1)).toEqual({ actor_type: "system", actor_id: "auth" });
	});

	it("does not accept a TOTP code twice", async () => {
		const h = await harness();
		const code = h.clock.freshCode();
		expect((await h.login({ totpCode: code })).res.statusCode).toBe(200);
		expect((await h.login({ totpCode: code })).res.statusCode).toBe(401);
	});

	it("rejects a malformed body with 400", async () => {
		const h = await harness();
		const res = await h.app.inject({
			method: "POST",
			url: "/auth/login",
			payload: { password: "x", totpCode: "12" },
		});
		expect(res.statusCode).toBe(400);
	});

	it("locks out after repeated failures, even for correct credentials", async () => {
		const h = await harness();
		for (let i = 0; i < 5; i++) await h.login({ password: "wrong password entirely" });
		const locked = await h.login();
		expect(locked.res.statusCode).toBe(429);
		expect(Number(locked.res.headers["retry-after"])).toBeGreaterThan(0);
		h.clock.advance(16 * 60_000);
		expect((await h.login()).res.statusCode).toBe(200);
	});
});

describe("session", () => {
	it("returns the session and the CSRF token to a logged-in browser", async () => {
		const h = await harness();
		const login = await h.login();
		const res = await h.app.inject({
			method: "GET",
			url: "/auth/session",
			headers: { cookie: login.cookie },
		});
		expect(res.statusCode).toBe(200);
		expect(res.json().csrfToken).toBe(login.session?.csrfToken);
	});

	it("expires after the absolute limit even when used", async () => {
		const h = await harness();
		const login = await h.login();
		for (let i = 0; i < 6; i++) {
			h.clock.advance(119 * 60_000);
			const status = (
				await h.app.inject({ method: "GET", url: "/approvals", headers: { cookie: login.cookie } })
			).statusCode;
			// 6 x 119 min = 11.9 h: still inside 12 h.
			expect(status).toBe(200);
		}
		h.clock.advance(10 * 60_000);
		const res = await h.app.inject({
			method: "GET",
			url: "/approvals",
			headers: { cookie: login.cookie },
		});
		expect(res.statusCode).toBe(401);
	});

	it("expires when idle", async () => {
		const h = await harness();
		const login = await h.login();
		h.clock.advance(2 * 3_600_000 + 1000);
		const res = await h.app.inject({
			method: "GET",
			url: "/approvals",
			headers: { cookie: login.cookie },
		});
		expect(res.statusCode).toBe(401);
	});

	it("logs out: clears the cookie, revokes the session and audits it", async () => {
		const h = await harness();
		const login = await h.login();
		const before = (await auditActions("operator.logout")).length;
		const out = await h.app.inject({ method: "POST", url: "/auth/logout", headers: login.headers });
		expect(out.statusCode).toBe(204);
		expect(String(out.headers["set-cookie"])).toMatch(/Expires=Thu, 01 Jan 1970/);
		const after = await h.app.inject({
			method: "GET",
			url: "/auth/session",
			headers: { cookie: login.cookie },
		});
		expect(after.statusCode).toBe(401);
		expect(await auditActions("operator.logout")).toHaveLength(before + 1);
	});
});

describe("CSRF", () => {
	it("refuses a session-cookie mutation without the token, or with a wrong one", async () => {
		const h = await harness();
		const login = await h.login();
		for (const headers of [
			{ cookie: login.cookie },
			{ cookie: login.cookie, [CSRF_HEADER]: "wrong" },
			{ cookie: login.cookie, [CSRF_HEADER]: `${login.session?.csrfToken}x` },
		]) {
			const res = await h.app.inject({
				method: "POST",
				url: "/approvals",
				headers,
				payload: newApproval,
			});
			expect(res.statusCode).toBe(403);
			expect(res.json()).toEqual({ error: "csrf" });
		}
	});

	it("accepts the right token, and does not ask for it on reads", async () => {
		const h = await harness();
		const login = await h.login();
		const created = await h.app.inject({
			method: "POST",
			url: "/approvals",
			headers: login.headers,
			payload: newApproval,
		});
		expect(created.statusCode).toBe(201);
		const read = await h.app.inject({
			method: "GET",
			url: "/approvals",
			headers: { cookie: login.cookie },
		});
		expect(read.statusCode).toBe(200);
	});

	it("does not leak the password into audit data", async () => {
		const { rows } = await owner.query(
			"select count(*)::int as n from audit_event where data::text like $1 or action like $1",
			[`%${PASSWORD}%`],
		);
		expect(rows[0].n).toBe(0);
	});
});
