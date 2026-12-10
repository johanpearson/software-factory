import { describe, expect, it } from "vitest";
import { runRepositories, stepPullRequest } from "../src/run-links.ts";

const sha = "0123456789abcdef0123456789abcdef01234567";
const incubator = { repos: ["me/incubator"] };
const repositories = runRepositories(
	[{ repo: "me/incubator" }, { repo: "me/incubator" }],
	incubator,
);

describe("runRepositories", () => {
	it("lists each repository once with its github.com page", () => {
		expect(repositories).toEqual([
			{ name: "me/incubator", url: "https://github.com/me/incubator" },
		]);
	});

	it("drops a repository the policy does not allow", () => {
		expect(runRepositories([{ repo: "evil/repo" }], incubator)).toEqual([]);
	});

	it.each(["me/incubator/../x", "javascript:x"])("drops %s even if the policy names it", (repo) => {
		expect(runRepositories([{ repo }], { repos: [repo] })).toEqual([]);
	});

	it("links nothing when the policy allows no repository", () => {
		expect(runRepositories([{ repo: "me/incubator" }], { repos: [] })).toEqual([]);
	});
});

describe("stepPullRequest", () => {
	it("links the merge step's pull request and merge commit", () => {
		const output = {
			pullRequestUrl: "https://github.com/me/incubator/pull/7",
			mergeCommitSha: sha,
		};
		expect(stepPullRequest(output, repositories)).toEqual({
			url: "https://github.com/me/incubator/pull/7",
			mergeCommitSha: sha,
			mergeCommitUrl: `https://github.com/me/incubator/commit/${sha}`,
		});
	});

	it("links a pull request an author step opened, which has no merge commit yet", () => {
		const output = { result: "Done", pullRequestUrl: "https://github.com/Me/Incubator/pull/3" };
		expect(stepPullRequest(output, repositories)).toEqual({
			url: "https://github.com/Me/Incubator/pull/3",
			mergeCommitSha: null,
			mergeCommitUrl: null,
		});
	});

	it.each([
		["another repository", { pullRequestUrl: "https://github.com/evil/repo/pull/1" }],
		["another host", { pullRequestUrl: "https://evil.example/me/incubator/pull/1" }],
		["a script URL", { pullRequestUrl: "javascript:alert(1)" }],
		["a path after the number", { pullRequestUrl: "https://github.com/me/incubator/pull/1/x" }],
		["no URL", { result: "Done" }],
		["output that is not an object", "https://github.com/me/incubator/pull/1"],
		["no output", null],
	])("ignores %s", (_, output) => {
		expect(stepPullRequest(output, repositories)).toBeNull();
	});

	it("keeps the pull request but drops a merge commit that is not a full SHA", () => {
		const output = {
			pullRequestUrl: "https://github.com/me/incubator/pull/7",
			mergeCommitSha: "abc/../../x",
		};
		expect(stepPullRequest(output, repositories)).toMatchObject({
			mergeCommitSha: null,
			mergeCommitUrl: null,
		});
	});
});
