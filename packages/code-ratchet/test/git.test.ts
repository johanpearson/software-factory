import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changedFiles, mergeBase, parseNameStatus, type Repo, readAt } from "../src/git.ts";
import type { RepoPath, RepoRoot, Revision } from "../src/types.ts";

describe("parseNameStatus", () => {
	it("keeps the old path of a rename, drops deletions, and treats additions and copies as new", () => {
		const out = [
			"M",
			"a.ts",
			"R087",
			"old.ts",
			"moved.ts",
			"D",
			"gone.ts",
			"A",
			"new.ts",
			"C100",
			"src.ts",
			"copy.ts",
			"",
		].join("\0");
		expect(parseNameStatus(out)).toEqual([
			{ path: "a.ts", basePath: "a.ts" },
			{ path: "moved.ts", basePath: "old.ts" },
			{ path: "new.ts" },
			{ path: "copy.ts" },
		]);
	});
});

describe("changedFiles against a real repository", () => {
	it("follows renames and counts untracked files as new", () => {
		const root = mkdtempSync(join(tmpdir(), "ratchet-git-"));
		const run = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
		run("init", "-q", "-b", "main");
		run("config", "user.email", "test@example.invalid");
		run("config", "user.name", "test");
		mkdirSync(join(root, "src"));
		const body = Array.from({ length: 20 }, (_, i) => `export const v${i} = ${i};`).join("\n");
		writeFileSync(join(root, "src/keep.ts"), "export const a = 1;\n");
		writeFileSync(join(root, "src/old.ts"), `${body}\n`);
		writeFileSync(join(root, "src/gone.ts"), "export const g = 1;\n");
		run("add", ".");
		run("commit", "-q", "-m", "base");

		run("switch", "-q", "-c", "work");
		writeFileSync(join(root, "src/keep.ts"), "export const a = 2;\n");
		renameSync(join(root, "src/old.ts"), join(root, "src/new-name.ts"));
		rmSync(join(root, "src/gone.ts"));
		run("add", "-A");
		run("commit", "-q", "-m", "work");
		writeFileSync(join(root, "src/untracked.ts"), "export const u = 1;\n");

		const repo: Repo = { root: root as RepoRoot, roots: ["src" as RepoPath] };
		const base = mergeBase(repo, "main" as Revision);
		expect(base).toBeDefined();
		const changes = changedFiles(repo, base as Revision).sort((a, b) =>
			a.path.localeCompare(b.path),
		);
		expect(changes).toEqual([
			{ path: "src/keep.ts", basePath: "src/keep.ts" },
			{ path: "src/new-name.ts", basePath: "src/old.ts" },
			{ path: "src/untracked.ts" },
		]);
		expect(readAt(repo, base as Revision, "src/keep.ts" as RepoPath)).toBe("export const a = 1;\n");
		expect(mergeBase(repo, "no-such-branch" as Revision)).toBeUndefined();
	});
});
