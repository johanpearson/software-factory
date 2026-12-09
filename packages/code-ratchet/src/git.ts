// The few git questions the ratchet asks. This is where paths and revisions enter as text, so
// this is where they are branded.
import { execFileSync } from "node:child_process";
import type { RepoPath, RepoRoot, Revision } from "./types.ts";

export interface Repo {
	root: RepoRoot;
	roots: RepoPath[];
}

export interface ChangedFile {
	path: RepoPath;
	/** The path at the base commit; absent for a new file. */
	basePath?: RepoPath;
}

function git(repo: Pick<Repo, "root">, args: string[]): string {
	return execFileSync("git", args, {
		cwd: repo.root,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
}

const lines = (out: string) => out.split("\n").filter(Boolean) as RepoPath[];

/** The top of the working tree that holds the current directory. */
export function findRepoRoot(): RepoRoot {
	return git({ root: process.cwd() as RepoRoot }, [
		"rev-parse",
		"--show-toplevel",
	]).trim() as RepoRoot;
}

/** Where this branch left `ref`; undefined when `ref` is not available locally. */
export function mergeBase(repo: Repo, ref: Revision): Revision | undefined {
	try {
		return git(repo, ["merge-base", "HEAD", ref]).trim() as Revision;
	} catch {
		return undefined;
	}
}

/** Tracked and untracked files under the repo's roots, as they are in the working tree. */
export function listFiles(repo: Repo): RepoPath[] {
	const out = git(repo, [
		"ls-files",
		"--cached",
		"--others",
		"--exclude-standard",
		"--",
		...repo.roots,
	]);
	return [...new Set(lines(out))].sort();
}

/** Tracked files under the repo's roots as they were at `commit`. */
export function listFilesAt(repo: Repo, commit: Revision): RepoPath[] {
	const out = git(repo, ["ls-tree", "-r", "--name-only", commit, "--", ...repo.roots]);
	return lines(out).sort();
}

/**
 * Files that differ between `base` and the working tree. A rename keeps its old path, so moving
 * a file keeps its score; deleted files are left out; untracked files count as new.
 */
export function changedFiles(repo: Repo, base: Revision): ChangedFile[] {
	const out = git(repo, ["diff", "--name-status", "-M", "-z", base, "--", ...repo.roots]);
	const untracked = git(repo, ["ls-files", "--others", "--exclude-standard", "--", ...repo.roots]);
	return [...parseNameStatus(out), ...lines(untracked).map((path) => ({ path }))];
}

/** Parses `git diff --name-status -z`: a status, then one path, or two for renames and copies. */
export function parseNameStatus(out: string): ChangedFile[] {
	const fields = out.split("\0") as RepoPath[];
	const changes: ChangedFile[] = [];
	let i = 0;
	while (i < fields.length - 1) {
		const status = fields[i] ?? "";
		const twoPaths = status.startsWith("R") || status.startsWith("C");
		const from = fields[i + 1] as RepoPath;
		const to = (twoPaths ? fields[i + 2] : from) as RepoPath;
		i += twoPaths ? 3 : 2;
		changes.push(...changeFor(status, from, to));
	}
	return changes;
}

function changeFor(status: string, from: RepoPath, to: RepoPath): ChangedFile[] {
	if (status === "D") return [];
	// An added file, or a copy, has no score of its own to keep.
	if (status === "A" || status.startsWith("C")) return [{ path: to }];
	return [{ path: to, basePath: from }];
}

export function readAt(repo: Repo, commit: Revision, path: RepoPath): string {
	return git(repo, ["show", `${commit}:${path}`]);
}
