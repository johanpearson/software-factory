import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureWorktree, runBranch } from "./worktree.ts";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

describe("ensureWorktree", () => {
	let root: string;
	let repo: string;
	let workspaces: string;
	const runId = "0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";

	beforeAll(() => {
		root = mkdtempSync(join(tmpdir(), "factory-wt-"));
		repo = join(root, "repo");
		workspaces = join(root, "workspaces");
		mkdirSync(repo);
		mkdirSync(workspaces);
		git(repo, "init", "-q", "-b", "main");
		git(repo, "config", "user.email", "t@example.com");
		git(repo, "config", "user.name", "t");
		git(repo, "config", "commit.gpgsign", "false");
		writeFileSync(join(repo, "README.md"), "hi\n");
		git(repo, "add", ".");
		git(repo, "commit", "-q", "-m", "init");
	});
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	it("creates a worktree on factory/run-<id>", async () => {
		const wt = await ensureWorktree({ repoDir: repo, workspacesRoot: workspaces, runId });
		expect(wt.branch).toBe(`factory/run-${runId}`);
		expect(existsSync(join(wt.path, "README.md"))).toBe(true);
		expect(git(wt.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(wt.branch);
	});

	it("reuses the worktree for a later step of the same run", async () => {
		const first = await ensureWorktree({ repoDir: repo, workspacesRoot: workspaces, runId });
		const second = await ensureWorktree({ repoDir: repo, workspacesRoot: workspaces, runId });
		expect(second).toEqual(first);
	});

	it("recreates the worktree from the existing branch if the directory is gone", async () => {
		const other = "7c1f2d3e-0000-4000-8000-000000000001";
		const first = await ensureWorktree({ repoDir: repo, workspacesRoot: workspaces, runId: other });
		writeFileSync(join(first.path, "work.txt"), "w\n");
		git(first.path, "add", ".");
		git(first.path, "commit", "-q", "-m", "work");
		git(repo, "worktree", "remove", "--force", first.path);
		const again = await ensureWorktree({ repoDir: repo, workspacesRoot: workspaces, runId: other });
		expect(existsSync(join(again.path, "work.txt"))).toBe(true);
	});

	it("rejects a run id that is not a UUID", async () => {
		expect(() => runBranch("../../etc")).toThrow();
		await expect(
			ensureWorktree({ repoDir: repo, workspacesRoot: workspaces, runId: "x; rm -rf /" }),
		).rejects.toThrow();
	});
});
