import { createSecretResolver, envSource, Redactor } from "@factory/secrets";
import { describe, expect, it } from "vitest";
import { createPullRequestOpener } from "./pull-request.ts";

const TOKEN = "github_pat_0123456789abcdefghijkl";
const token = await createSecretResolver({
	sources: [envSource({ FACTORY_WORKER_GITHUB_TOKEN: TOKEN })],
	redactor: new Redactor(),
}).require("FACTORY_WORKER_GITHUB_TOKEN");

const BRANCH = "factory/run-0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";

interface Call {
	method: string;
	url: string;
	auth: string;
	body?: Record<string, unknown>;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** A GitHub that knows one repository, its default branch and the open pull requests. */
function fakeGitHub(options: { defaultBranch?: string; open?: { html_url: string }[] } = {}) {
	const calls: Call[] = [];
	let failWith: number | null = null;
	const routes = new Map<string, () => Response>([
		[
			"GET /repos/me/incubator",
			() => json(200, { default_branch: options.defaultBranch ?? "main" }),
		],
		["GET /repos/me/incubator/pulls", () => json(200, options.open ?? [])],
		[
			"POST /repos/me/incubator/pulls",
			() => json(201, { html_url: "https://github.com/me/incubator/pull/7" }),
		],
	]);
	const impl = (async (url: string, init: RequestInit = {}) => {
		const method = init.method ?? "GET";
		calls.push({
			method,
			url,
			auth: (init.headers as Record<string, string>).authorization ?? "",
			body: init.body ? JSON.parse(String(init.body)) : undefined,
		});
		if (failWith) return json(failWith, { message: `nope ${TOKEN}` });
		const handler = routes.get(`${method} ${new URL(url).pathname}`);
		return handler ? handler() : json(404, {});
	}) as unknown as typeof fetch;
	return { impl, calls, failWith: (s: number | null) => (failWith = s) };
}

const open = (gh: ReturnType<typeof fakeGitHub>) =>
	createPullRequestOpener({
		repo: "me/incubator",
		token,
		fetch: gh.impl,
		redact: (t) => t.replaceAll(TOKEN, "[redacted]"),
	});
const input = { branch: BRANCH, title: "Run 0b9a3c1e: assessment", body: "Opened by the factory." };

describe("createPullRequestOpener", () => {
	it("opens a pull request from the run branch into the default branch", async () => {
		const gh = fakeGitHub({ defaultBranch: "trunk" });
		expect(await open(gh)(input)).toBe("https://github.com/me/incubator/pull/7");
		const post = gh.calls.find((c) => c.method === "POST");
		expect(post?.body).toEqual({
			title: input.title,
			body: input.body,
			head: BRANCH,
			// Read from the repository, never taken from the caller.
			base: "trunk",
		});
	});

	// A retry, or a second visit to the same step, pushes the same branch again.
	it("reuses the open pull request for the branch instead of opening another", async () => {
		const gh = fakeGitHub({ open: [{ html_url: "https://github.com/me/incubator/pull/3" }] });
		expect(await open(gh)(input)).toBe("https://github.com/me/incubator/pull/3");
		expect(gh.calls.some((c) => c.method === "POST")).toBe(false);
		const list = gh.calls.find((c) => c.url.includes("/pulls?"));
		expect(list?.url).toContain(`head=me%3A${encodeURIComponent(BRANCH)}`);
		expect(list?.url).toContain("state=open");
	});

	it("sends the token only to api.github.com", async () => {
		const gh = fakeGitHub();
		await open(gh)(input);
		for (const c of gh.calls) {
			expect(new URL(c.url).origin).toBe("https://api.github.com");
			expect(c.auth).toBe(`Bearer ${TOKEN}`);
		}
	});

	it("refuses a branch that is not a run branch, before any request", async () => {
		const gh = fakeGitHub();
		await expect(open(gh)({ ...input, branch: "main" })).rejects.toThrow(/run branch/);
		expect(gh.calls).toEqual([]);
	});

	it("explains a permission failure without repeating the token", async () => {
		const gh = fakeGitHub();
		gh.failWith(403);
		const error = await open(gh)(input).catch((e: Error) => e);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toMatch(/403/);
		expect((error as Error).message).not.toContain(TOKEN);
	});
});
