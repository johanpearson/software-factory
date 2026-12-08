import { createSecretResolver, envSource, Redactor } from "@factory/secrets";
import { describe, expect, it } from "vitest";
import { createGitHubApi } from "./github-api.ts";
import { createPullClient } from "./github-pulls.ts";
import { mergeRunPull, type PullClient, type RunPull } from "./merge-pull.ts";

const BRANCH = "factory/run-0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";
const APPROVED = "a".repeat(40);
const MOVED = "b".repeat(40);
const MERGED = "c".repeat(40);

const pull = (over: Partial<RunPull> = {}): RunPull => ({
	number: 7,
	url: "https://github.com/me/incubator/pull/7",
	state: "open",
	merged: false,
	headSha: APPROVED,
	mergeCommitSha: null,
	...over,
});

/** A fake GitHub client: what `find` answers, and a record of what was merged. */
function fakeClient(found: RunPull | null) {
	const merges: { number: number; expectedHead: string }[] = [];
	const client: PullClient = {
		find: async () => found,
		squashMerge: async (p, expectedHead) => {
			merges.push({ number: p.number, expectedHead });
			return { mergeCommitSha: MERGED };
		},
	};
	return { client, merges };
}

const request = { branch: BRANCH, approvedCommit: APPROVED };

describe("mergeRunPull", () => {
	it("squash-merges an open pull request that ends at the approved commit", async () => {
		const { client, merges } = fakeClient(pull());
		expect(await mergeRunPull(client, request)).toEqual({
			merged: true,
			pullRequestUrl: pull().url,
			mergeCommitSha: MERGED,
		});
		expect(merges).toEqual([{ number: 7, expectedHead: APPROVED }]);
	});

	it("fails without merging when the head moved, naming both commits", async () => {
		const { client, merges } = fakeClient(pull({ headSha: MOVED }));
		const verdict = await mergeRunPull(client, request);
		expect(verdict).toMatchObject({ merged: false, retryable: false });
		expect(verdict).toHaveProperty("error", expect.stringContaining(MOVED.slice(0, 12)));
		expect(verdict).toHaveProperty("error", expect.stringContaining(APPROVED.slice(0, 12)));
		expect(merges).toEqual([]);
	});

	it("counts an already merged pull request as success, whatever its head", async () => {
		const done = pull({ state: "closed", merged: true, headSha: MOVED, mergeCommitSha: MERGED });
		const { client, merges } = fakeClient(done);
		expect(await mergeRunPull(client, request)).toMatchObject({
			merged: true,
			mergeCommitSha: MERGED,
		});
		expect(merges).toEqual([]);
	});

	it("fails when the pull request was closed unmerged, or there is none", async () => {
		expect(await mergeRunPull(fakeClient(pull({ state: "closed" })).client, request)).toMatchObject(
			{ merged: false, retryable: false },
		);
		expect(await mergeRunPull(fakeClient(null).client, request)).toMatchObject({
			merged: false,
			error: expect.stringContaining("no pull request"),
		});
	});

	it("refuses a branch that is not a run branch", async () => {
		await expect(
			mergeRunPull(fakeClient(pull()).client, { ...request, branch: "main" }),
		).rejects.toThrow(/not a run branch/);
	});
});

describe("createPullClient", () => {
	const TOKEN = "github_pat_0123456789abcdefghijkl";
	const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

	async function client(respond: (method: string, url: URL, body: unknown) => Response) {
		const token = await createSecretResolver({
			sources: [envSource({ GITHUB_TOKEN: TOKEN })],
			redactor: new Redactor(),
		}).require("GITHUB_TOKEN");
		const calls: { method: string; url: URL; body: unknown }[] = [];
		const impl = (async (url: string, init: RequestInit = {}) => {
			const call = {
				method: init.method ?? "GET",
				url: new URL(url),
				body: init.body ? JSON.parse(String(init.body)) : undefined,
			};
			calls.push(call);
			return respond(call.method, call.url, call.body);
		}) as unknown as typeof fetch;
		const github = createGitHubApi({ repo: "me/incubator", token, fetch: impl, redact: (t) => t });
		return { pulls: createPullClient(github), calls };
	}

	const raw = (over: object = {}) => ({
		number: 7,
		html_url: "https://github.com/me/incubator/pull/7",
		state: "open",
		merged_at: null,
		merge_commit_sha: null,
		head: { sha: APPROVED },
		...over,
	});

	it("finds the newest pull request for the head branch, open or not", async () => {
		const { pulls, calls } = await client(() => json(200, [raw()]));
		expect(await pulls.find(BRANCH)).toEqual(pull());
		expect(calls[0]?.url.searchParams.get("state")).toBe("all");
		expect(calls[0]?.url.searchParams.get("head")).toBe(`me:${BRANCH}`);
	});

	it("reads a merged pull request's merge commit", async () => {
		const { pulls } = await client(() =>
			json(200, [
				raw({ state: "closed", merged_at: "2026-12-08T10:00:00Z", merge_commit_sha: MERGED }),
			]),
		);
		expect(await pulls.find(BRANCH)).toMatchObject({ merged: true, mergeCommitSha: MERGED });
	});

	it("returns null when there is no pull request", async () => {
		const { pulls } = await client(() => json(200, []));
		expect(await pulls.find(BRANCH)).toBeNull();
	});

	it("merges with the squash method, guarded by the expected head", async () => {
		const { pulls, calls } = await client(() => json(200, { sha: MERGED, merged: true }));
		expect(await pulls.squashMerge(pull(), APPROVED)).toEqual({ mergeCommitSha: MERGED });
		expect(calls[0]).toMatchObject({
			method: "PUT",
			body: { merge_method: "squash", sha: APPROVED },
		});
		expect(calls[0]?.url.pathname).toBe("/repos/me/incubator/pulls/7/merge");
	});

	it("throws when GitHub refuses the merge", async () => {
		const { pulls } = await client(() => json(409, { message: "Head branch was modified" }));
		await expect(pulls.squashMerge(pull(), APPROVED)).rejects.toThrow(/409/);
	});
});
