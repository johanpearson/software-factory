import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecretResolver, envSource, Redactor } from "@factory/secrets";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBaseRefresher } from "./base-branch.ts";
import { ensureWorktree } from "./worktree.ts";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const runId = "0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";
let root: string;
let remote: string;
let repo: string;
let other: string;

async function refresher({ defaultBranch = "main" }: { defaultBranch?: string } = {}) {
	const token = await createSecretResolver({
		sources: [envSource({ GITHUB_TOKEN: "ghp_worker_token_0123456789abcdef" })],
		redactor: new Redactor(),
	}).require("GITHUB_TOKEN");
	return createBaseRefresher({
		github: { repo: "me/incubator", defaultBranch: async () => defaultBranch },
		token,
		redact: (t) => t,
		remoteUrl: () => remote,
	});
}

function commitFile({ dir, name }: { dir: string; name: string }) {
	writeFileSync(join(dir, name), `${name}\n`);
	git(dir, "add", ".");
	git(dir, "commit", "-q", "-m", name);
}

function initRepo({ dir }: { dir: string }) {
	mkdirSync(dir);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.email", "operator@example.com");
	git(dir, "config", "user.name", "Operator");
	git(dir, "config", "commit.gpgsign", "false");
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "factory-base-"));
	remote = join(root, "remote.git");
	repo = join(root, "repo");
	other = join(root, "other");
	git(root, "init", "-q", "--bare", "-b", "main", remote);
	initRepo({ dir: repo });
	commitFile({ dir: repo, name: "README.md" });
	git(repo, "push", "-q", remote, "main");
	// Someone else lands a commit on the remote default branch; the checkout has not seen it.
	git(root, "clone", "-q", remote, other);
	git(other, "config", "user.email", "o@example.com");
	git(other, "config", "user.name", "O");
	git(other, "config", "commit.gpgsign", "false");
	commitFile({ dir: other, name: "approved.md" });
	git(other, "push", "-q", "origin", "main");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("createBaseRefresher", () => {
	it("fetches the remote default branch and returns the ref", async () => {
		const ref = await (await refresher())(repo);
		expect(ref).toBe("refs/remotes/origin/main");
		expect(git(repo, "rev-parse", ref)).toBe(git(other, "rev-parse", "HEAD"));
	});

	it("lets a new run branch start from what the remote has merged", async () => {
		const refreshBase = await refresher();
		const wt = await ensureWorktree({
			repoDir: repo,
			workspacesRoot: join(root, "workspaces"),
			runId,
			base: () => refreshBase(repo),
		});
		expect(git(wt.path, "ls-files")).toContain("approved.md");
	});

	it("does not fetch when the run branch already exists", async () => {
		let fetched = 0;
		const workspacesRoot = join(root, "workspaces");
		const base = async () => {
			fetched++;
			return "HEAD";
		};
		await ensureWorktree({ repoDir: repo, workspacesRoot, runId, base });
		await ensureWorktree({ repoDir: repo, workspacesRoot, runId, base });
		expect(fetched).toBe(1);
	});

	it("refuses a default branch name that git could read as an option", async () => {
		await expect((await refresher({ defaultBranch: "--upload-pack=x" }))(repo)).rejects.toThrow(
			/refusing/,
		);
	});
});
