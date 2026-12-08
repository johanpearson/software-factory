import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contentHashOf, GitHubArtefacts, MAX_ARTEFACT_BYTES } from "../src/github-artefacts.ts";
import { nextPath, REPO, RUN_BRANCH, GITHUB_TOKEN as TOKEN } from "./artefact-fixtures.ts";
import { type FakeGitHub, startFakeGitHub } from "./fake-github.ts";

let github: FakeGitHub;
let resolver: GitHubArtefacts;

beforeAll(async () => {
	github = await startFakeGitHub(TOKEN);
	resolver = new GitHubArtefacts({ token: TOKEN, allowedRepos: [REPO], baseUrl: github.url });
});

afterAll(async () => {
	await github?.close();
});

describe("GitHubArtefacts.current", () => {
	it("returns the latest commit touching the path and the hash of the file at it", async () => {
		const path = nextPath();
		github.commit({ repo: REPO, path }, "first");
		const sha = github.commit({ repo: REPO, path }, "second");
		expect(await resolver.current({ repo: REPO, path })).toEqual({
			commitSha: sha,
			contentHash: contentHashOf(Buffer.from("second")),
		});
	});

	it("answers null for a path that never existed or was deleted", async () => {
		const path = nextPath();
		expect(await resolver.current({ repo: REPO, path })).toBeNull();
		github.commit({ repo: REPO, path }, "here");
		github.commit({ repo: REPO, path }, null);
		expect(await resolver.current({ repo: REPO, path })).toBeNull();
	});

	it("hashes as sha256: plus hex of the bytes", () => {
		expect(contentHashOf(Buffer.from("abc"))).toBe(
			"sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
	});
});

// The worker pushes to a run branch and opens a pull request, so until it is merged the document
// is on that branch and not on the default one (#107).
describe("GitHubArtefacts.current on a run branch", () => {
	it("finds a document that exists only on the branch it is told to watch", async () => {
		const path = nextPath();
		const sha = github.commit({ repo: REPO, path, branch: RUN_BRANCH }, "draft");
		expect(await resolver.current({ repo: REPO, path, ref: RUN_BRANCH })).toEqual({
			commitSha: sha,
			contentHash: contentHashOf(Buffer.from("draft")),
		});
		// Without the branch it looks at the default one, where the file is not.
		expect(await resolver.current({ repo: REPO, path })).toBeNull();
	});

	it("reports the newest commit on that branch, not the default branch's", async () => {
		const path = nextPath();
		github.commit({ repo: REPO, path }, "on main");
		github.commit({ repo: REPO, path, branch: RUN_BRANCH }, "first draft");
		const edited = github.commit({ repo: REPO, path, branch: RUN_BRANCH }, "edited in review");
		expect(await resolver.current({ repo: REPO, path, ref: RUN_BRANCH })).toMatchObject({
			commitSha: edited,
		});
	});

	it("asks GitHub for that branch with the sha parameter", async () => {
		const path = nextPath();
		github.commit({ repo: REPO, path, branch: RUN_BRANCH }, "x");
		github.requests.length = 0;
		await resolver.current({ repo: REPO, path, ref: RUN_BRANCH });
		expect(github.requests[0]).toContain(`sha=${encodeURIComponent(RUN_BRANCH)}`);
	});

	// The pull request is merged and GitHub deletes the branch before the operator decides.
	it("falls back to the default branch when the branch is gone", async () => {
		const path = nextPath();
		github.commit({ repo: REPO, path, branch: RUN_BRANCH }, "final");
		const merged = github.commit({ repo: REPO, path }, "final");
		github.dropBranch({ repo: REPO, branch: RUN_BRANCH });
		expect(await resolver.current({ repo: REPO, path, ref: RUN_BRANCH })).toEqual({
			commitSha: merged,
			contentHash: contentHashOf(Buffer.from("final")),
		});
	});

	it("answers null when the branch is gone and the file never reached the default branch", async () => {
		const path = nextPath();
		github.commit({ repo: REPO, path, branch: RUN_BRANCH }, "lost");
		github.dropBranch({ repo: REPO, branch: RUN_BRANCH });
		expect(await resolver.current({ repo: REPO, path, ref: RUN_BRANCH })).toBeNull();
	});

	// The ref goes into a URL query string, so only what a branch name needs is allowed.
	it.each(["x&path=other.md", "a b", "../main", "-flag", "a?b", "x".repeat(300), ""])(
		"refuses the branch %j without calling GitHub",
		async (ref) => {
			github.requests.length = 0;
			await expect(resolver.current({ repo: REPO, path: nextPath(), ref })).rejects.toThrow(
				/not a valid branch/,
			);
			expect(github.requests).toEqual([]);
		},
	);
});

describe("GitHubArtefacts safety", () => {
	it("refuses a repository that is not configured, without calling GitHub", async () => {
		const before = github.requests.length;
		await expect(resolver.current({ repo: "other/repo", path: "a.md" })).rejects.toThrow(
			/not configured/,
		);
		expect(github.requests.length).toBe(before);
	});

	it("refuses paths that escape the repository", async () => {
		for (const path of ["../x.md", "a/../b.md", "/abs.md", "a//b.md", ""]) {
			await expect(resolver.current({ repo: REPO, path }), path).rejects.toThrow(/relative path/);
		}
	});

	it("refuses a file over the size limit", async () => {
		const path = nextPath();
		const sha = github.commit({ repo: REPO, path }, "x".repeat(MAX_ARTEFACT_BYTES + 1));
		await expect(resolver.read({ repo: REPO, path, commitSha: sha })).rejects.toThrow(
			/larger than/,
		);
	});

	it("sends the token only to the configured server, and never repeats it in an error", async () => {
		github.failWith(500);
		const error = await resolver.current({ repo: REPO, path: nextPath() }).catch((e) => e);
		github.failWith(null);
		expect(String(error.message)).toMatch(/500/);
		expect(String(error.message)).not.toContain(TOKEN);
		expect(new Set(github.authHeaders)).toEqual(new Set([`Bearer ${TOKEN}`]));

		const wrong = new GitHubArtefacts({
			token: "not-the-token-0000",
			allowedRepos: [REPO],
			baseUrl: github.url,
		});
		await expect(wrong.current({ repo: REPO, path: nextPath() })).rejects.toThrow(/401/);

		const unreachable = new GitHubArtefacts({
			token: TOKEN,
			allowedRepos: [REPO],
			baseUrl: "http://127.0.0.1:1",
		});
		const failure = await unreachable.current({ repo: REPO, path: "a.md" }).catch((e) => e);
		expect(String(failure.message)).toBe("GitHub could not be reached");
	});
});
