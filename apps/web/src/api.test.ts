import { CSRF_HEADER } from "@factory/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiError, apiPost, forgetSession, rememberSession } from "./api.ts";

interface Seen {
	method: string;
	path: string;
	csrf: string | null;
}

/** A fake API: `session` answers GET /auth/session, `post` answers each POST in turn. */
function fakeApi(post: (Response | (() => Response))[], sessionToken = "fresh-token") {
	const seen: Seen[] = [];
	const queue = [...post];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
		const headers = (init.headers ?? {}) as Record<string, string>;
		const method = init.method ?? "GET";
		seen.push({ method, path: url, csrf: headers[CSRF_HEADER] ?? null });
		if (method === "GET" && url === "/api/auth/session") {
			return new Response(
				JSON.stringify({
					actor: { type: "operator", id: "operator" },
					csrfToken: sessionToken,
					expiresAt: new Date().toISOString(),
				}),
				{ status: 200 },
			);
		}
		const next = queue.shift();
		if (!next) throw new Error("unexpected request");
		return typeof next === "function" ? next() : next;
	});
	return seen;
}

const csrf403 = () => new Response(JSON.stringify({ error: "csrf" }), { status: 403 });
const ok = () => new Response(JSON.stringify({ ok: true }), { status: 201 });
const Ok = z.object({ ok: z.boolean() });

beforeEach(() => forgetSession());
afterEach(() => vi.unstubAllGlobals());

describe("apiPost and the CSRF token", () => {
	it("sends the token it was given at sign-in", async () => {
		rememberSession({
			actor: { type: "operator", id: "operator" },
			csrfToken: "from-login",
			expiresAt: new Date().toISOString(),
		});
		const seen = fakeApi([ok]);
		await apiPost("/ideas", Ok, {});
		expect(seen.map((s) => s.csrf)).toEqual(["from-login"]);
	});

	// The page lost its in-memory token (a hot reload, another tab signing in) while the cookie
	// stayed valid. The operator should not have to know that.
	it("re-reads the session and retries once when the token was missing", async () => {
		const seen = fakeApi([csrf403, ok]);
		await expect(apiPost("/ideas", Ok, {})).resolves.toEqual({ ok: true });
		expect(seen).toEqual([
			{ method: "POST", path: "/api/ideas", csrf: null },
			{ method: "GET", path: "/api/auth/session", csrf: null },
			{ method: "POST", path: "/api/ideas", csrf: "fresh-token" },
		]);
	});

	it("does the same when the token it held was stale", async () => {
		rememberSession({
			actor: { type: "operator", id: "operator" },
			csrfToken: "stale",
			expiresAt: new Date().toISOString(),
		});
		const seen = fakeApi([csrf403, ok]);
		await apiPost("/ideas", Ok, {});
		expect(seen.map((s) => s.csrf)).toEqual(["stale", null, "fresh-token"]);
	});

	it("gives up after one retry instead of looping", async () => {
		const seen = fakeApi([csrf403, csrf403]);
		const error = await apiPost("/ideas", Ok, {}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).code).toBe("csrf");
		expect(seen.filter((s) => s.method === "POST")).toHaveLength(2);
	});

	it("does not retry a 403 that is not about the token", async () => {
		const seen = fakeApi([
			() => new Response(JSON.stringify({ error: "forbidden", message: "no" }), { status: 403 }),
		]);
		await expect(apiPost("/ideas", Ok, {})).rejects.toMatchObject({ code: "forbidden" });
		expect(seen.filter((s) => s.method === "POST")).toHaveLength(1);
	});

	it("says what to do when the session itself is gone", async () => {
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) =>
			init.method === "POST"
				? new Response(JSON.stringify({ error: "csrf" }), { status: 403 })
				: new Response("{}", { status: 401 }),
		);
		const error = await apiPost("/ideas", Ok, {}).catch((e: unknown) => e);
		expect((error as ApiError).message).toMatch(/reload/i);
	});
});
