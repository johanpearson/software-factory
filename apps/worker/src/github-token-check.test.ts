import { createSecretResolver, envSource, Redactor } from "@factory/secrets";
import { describe, expect, it } from "vitest";
import { checkPushToken } from "./github-token-check.ts";

const TOKEN = "github_pat_0123456789abcdefghijkl";
const token = await createSecretResolver({
	sources: [envSource({ FACTORY_WORKER_GITHUB_TOKEN: TOKEN })],
	redactor: new Redactor(),
}).require("FACTORY_WORKER_GITHUB_TOKEN");

const reply = (status: number, body: unknown = {}) =>
	(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

const check = (fetchImpl: typeof fetch) =>
	checkPushToken({ repo: "me/incubator", token, fetch: fetchImpl });

describe("checkPushToken", () => {
	it("accepts a token that can push", async () => {
		expect(await check(reply(200, { permissions: { push: true } }))).toEqual({ ok: true });
	});

	it("sends the token to api.github.com for the configured repository only", async () => {
		const seen: { url: string; auth: string }[] = [];
		await check((async (url: string, init: RequestInit) => {
			seen.push({ url, auth: (init.headers as Record<string, string>).authorization ?? "" });
			return new Response("{}", { status: 200 });
		}) as unknown as typeof fetch);
		expect(seen).toEqual([
			{ url: "https://api.github.com/repos/me/incubator", auth: `Bearer ${TOKEN}` },
		]);
	});

	it("says the token is wrong on a 401, without repeating it", async () => {
		const result = await check(reply(401, { message: `Bad credentials ${TOKEN}` }));
		expect(result).toMatchObject({ ok: false, problem: expect.stringContaining("401") });
		expect(JSON.stringify(result)).not.toContain(TOKEN);
	});

	it.each([403, 404])("says the token cannot see the repository on a %i", async (status) => {
		expect(await check(reply(status))).toMatchObject({
			ok: false,
			problem: expect.stringContaining("cannot see me/incubator"),
		});
	});

	it("rejects a token that can only read", async () => {
		expect(await check(reply(200, { permissions: { push: false } }))).toMatchObject({
			ok: false,
			problem: expect.stringContaining("not write"),
		});
	});

	it("does not stop the worker when GitHub is unreachable or failing", async () => {
		const offline = (async () => {
			throw new TypeError("fetch failed");
		}) as typeof fetch;
		expect(await check(offline)).toEqual({ ok: "unknown", reason: "fetch failed" });
		expect(await check(reply(502))).toEqual({ ok: "unknown", reason: "GitHub answered 502" });
	});
});
