import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecretResolver, envSource, Redactor } from "@factory/secrets";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contentHashOf, createGitPublisher } from "./publish-artefacts.ts";
import type { PullRequestOpener } from "./pull-request.ts";
import { ensureWorktree } from "./worktree.ts";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const runId = "0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";
const TOKEN = "ghp_worker_token_0123456789abcdef";
const produces = [{ type: "opportunity_assessment", path: "ideas/*/assessment.md" }];

let root: string;
let remote: string;
let repo: string;
let worktree: { path: string; branch: string };

async function publisher(openPullRequest?: PullRequestOpener) {
	const redactor = new Redactor();
	const token = await createSecretResolver({
		sources: [envSource({ GITHUB_TOKEN: TOKEN })],
		redactor,
	}).require("GITHUB_TOKEN");
	return createGitPublisher({
		repo: "owner/incubator",
		token,
		redact: (t) => redactor.redact(t),
		remoteUrl: () => remote,
		openPullRequest,
	});
}

const input = () => ({
	worktree: worktree.path,
	branch: worktree.branch,
	runId,
	stepKey: "assess",
	produces,
});

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "factory-publish-"));
	remote = join(root, "remote.git");
	repo = join(root, "repo");
	mkdirSync(repo);
	git(root, "init", "-q", "--bare", "-b", "main", remote);
	git(repo, "init", "-q", "-b", "main");
	git(repo, "config", "user.email", "operator@example.com");
	git(repo, "config", "user.name", "Operator");
	git(repo, "config", "commit.gpgsign", "false");
	writeFileSync(join(repo, "README.md"), "incubator\n");
	git(repo, "add", ".");
	git(repo, "commit", "-q", "-m", "init");
	git(repo, "push", "-q", remote, "main");
	worktree = await ensureWorktree({
		repoDir: repo,
		workspacesRoot: join(root, "workspaces"),
		runId,
	});
	mkdirSync(join(worktree.path, "ideas/a"), { recursive: true });
	writeFileSync(join(worktree.path, "ideas/a/assessment.md"), "# Assessment\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// These run real git, which takes 5 to 10 seconds a test on a loaded machine; the default 5 s
// timeout made a different one fail on each run.
const GIT_TEST_TIMEOUT = 30_000;

describe("pull request after the push (#87)", { timeout: GIT_TEST_TIMEOUT }, () => {
	it("opens one for the run branch once the push has succeeded and returns its URL", async () => {
		const seen: { branch: string; title: string; remoteHadBranch: boolean }[] = [];
		const opener: PullRequestOpener = async (pr) => {
			// By now the branch is on the remote, so GitHub could see it.
			let remoteHadBranch = true;
			try {
				git(remote, "rev-parse", pr.branch);
			} catch {
				remoteHadBranch = false;
			}
			seen.push({ branch: pr.branch, title: pr.title, remoteHadBranch });
			return "https://github.com/owner/incubator/pull/9";
		};
		const result = await (await publisher(opener)).publish(input());
		expect(result.pullRequestUrl).toBe("https://github.com/owner/incubator/pull/9");
		expect(seen).toEqual([
			{
				branch: worktree.branch,
				title: `Run ${runId.slice(0, 8)}: opportunity_assessment`,
				remoteHadBranch: true,
			},
		]);
	});

	// The document is pushed and recorded; the pull request is a convenience for the reader.
	it("keeps the artefacts and reports the reason when the pull request cannot be opened", async () => {
		const opener: PullRequestOpener = async () => {
			throw new Error(`GitHub answered 403 ${TOKEN}`);
		};
		const result = await (await publisher(opener)).publish(input());
		expect(result.artefacts).toHaveLength(1);
		expect(result.pullRequestUrl).toBeUndefined();
		expect(result.pullRequestError).toMatch(/403/);
		expect(result.pullRequestError).not.toContain(TOKEN);
	});

	it("opens nothing when the push fails", async () => {
		let opened = false;
		const p = await publisher(async () => {
			opened = true;
			return "https://github.com/owner/incubator/pull/1";
		});
		rmSync(remote, { recursive: true, force: true });
		await expect(p.publish(input())).rejects.toThrow(/git push failed/);
		expect(opened).toBe(false);
	});

	it("is optional: without an opener the result has no pull request", async () => {
		const result = await (await publisher()).publish(input());
		expect(result.pullRequestUrl).toBeUndefined();
		expect(result.pullRequestError).toBeUndefined();
	});
});

describe("createGitPublisher", { timeout: GIT_TEST_TIMEOUT }, () => {
	it("commits a declared file as the factory, pushes the run branch and returns the reference", async () => {
		const { artefacts, leftOut } = await (await publisher()).publish(input());

		const sha = git(remote, "rev-parse", worktree.branch);
		expect(artefacts).toEqual([
			{
				type: "opportunity_assessment",
				repo: "owner/incubator",
				path: "ideas/a/assessment.md",
				commitSha: sha,
				contentHash: contentHashOf(Buffer.from("# Assessment\n")),
				// Until the pull request is merged the document is only on this branch (#107).
				ref: worktree.branch,
			},
		]);
		expect(leftOut).toEqual([]);
		expect(git(remote, "log", "-1", "--format=%an <%ae>|%cn|%s", sha)).toBe(
			`Software Factory <factory@software-factory.invalid>|Software Factory|Run ${runId}, step assess: opportunity_assessment`,
		);
	});

	it("never moves the default branch", async () => {
		const before = git(remote, "rev-parse", "main");
		await (await publisher()).publish(input());
		expect(git(remote, "rev-parse", "main")).toBe(before);
	});

	it("refuses to push any branch but the run branch", async () => {
		const p = await publisher();
		for (const branch of ["main", "master", "factory/run-other", `${worktree.branch}/../main`]) {
			await expect(p.publish({ ...input(), branch })).rejects.toThrow(/refusing to push/);
		}
		expect(git(remote, "branch", "--list").replace(/[\s*]/g, "")).toBe("main");
	});

	it("commits only declared files and reports the rest, even ones the agent staged", async () => {
		writeFileSync(join(worktree.path, "notes.md"), "scratch\n");
		writeFileSync(join(worktree.path, "staged.md"), "staged by the agent\n");
		git(worktree.path, "add", "staged.md");

		const { artefacts, leftOut } = await (await publisher()).publish(input());

		expect(leftOut.sort()).toEqual(["notes.md", "staged.md"]);
		const files = git(remote, "ls-tree", "-r", "--name-only", artefacts[0]?.commitSha ?? "");
		expect(files.split("\n").sort()).toEqual(["README.md", "ideas/a/assessment.md"]);
	});

	it("is repeatable: a retry with nothing new makes no new commit", async () => {
		const p = await publisher();
		const first = await p.publish(input());
		const second = await p.publish(input());
		expect(second.artefacts).toEqual(first.artefacts);
		expect(git(worktree.path, "rev-list", "--count", "main..HEAD")).toBe("1");
	});

	it("does not run a hook the agent planted in the shared .git directory", async () => {
		const marker = join(root, "hook-ran");
		const hooks = join(repo, ".git/hooks");
		for (const name of ["pre-commit", "commit-msg", "pre-push"]) {
			writeFileSync(join(hooks, name), `#!/bin/sh\ntouch "${marker.replaceAll("\\", "/")}"\n`, {
				mode: 0o755,
			});
		}
		await (await publisher()).publish(input());
		expect(existsSync(marker)).toBe(false);
	});

	it("keeps the token out of an error when the push fails", async () => {
		const redactor = new Redactor();
		const token = await createSecretResolver({
			sources: [envSource({ GITHUB_TOKEN: TOKEN })],
			redactor,
		}).require("GITHUB_TOKEN");
		const broken = createGitPublisher({
			repo: "owner/incubator",
			token,
			redact: (t) => redactor.redact(t),
			remoteUrl: () => join(root, "does-not-exist.git"),
		});
		const error = await broken.publish(input()).catch((e: Error) => e);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toMatch(/git push failed/);
		expect((error as Error).message).not.toContain(TOKEN);
		expect((error as Error).message).not.toContain(
			Buffer.from(`x-access-token:${TOKEN}`).toString("base64"),
		);
	});
});
