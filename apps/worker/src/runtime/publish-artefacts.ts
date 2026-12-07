import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import type { ArtefactRef, ProducedArtefact } from "@factory/contracts";
import { reveal, type Secret } from "@factory/secrets";
import { z } from "zod";
import { foundArtefacts } from "./produces.ts";
import type { PullRequestOpener } from "./pull-request.ts";
import { runBranch } from "./worktree.ts";

const exec = promisify(execFile);

const FACTORY_NAME = "Software Factory";
const FACTORY_EMAIL = "factory@software-factory.invalid";
const MAX_BLOB_BYTES = 2 * 1024 * 1024;
// A GitHub "owner/name". The repo only ever becomes part of a URL we build, never a shell word.
const Repo = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);

/** Same format the API computes when it verifies an approval (`contentHashOf`). */
export const contentHashOf = (bytes: Uint8Array): string =>
	`sha256:${createHash("sha256").update(bytes).digest("hex")}`;

export interface PublishInput {
	/** The run's worktree, with the branch from `ensureWorktree` checked out. */
	worktree: string;
	branch: string;
	runId: string;
	stepKey: string;
	produces: readonly ProducedArtefact[];
}

export interface PublishResult {
	artefacts: ArtefactRef[];
	/** Changes in the worktree that the step did not declare. They stay uncommitted. */
	leftOut: string[];
	/** The open pull request for the run branch, when one could be opened. */
	pullRequestUrl?: string;
	/** Why there is none. The step still succeeds: the document is pushed and recorded. */
	pullRequestError?: string;
}

export interface ArtefactPublisher {
	publish(input: PublishInput): Promise<PublishResult>;
}

export interface GitPublisherOptions {
	/** "owner/name" of the incubator repository. */
	repo: string;
	/** Fine-grained token with Contents and Pull requests write on that one repository. */
	token: Secret;
	/** Scrubs text before it goes into an error. The resolver's redactor, in production. */
	redact: (text: string) => string;
	/** Opens the pull request after a push. Without it the branch is pushed and nothing more. */
	openPullRequest?: PullRequestOpener;
	/** For tests: where to push instead of GitHub. */
	remoteUrl?: (repo: string) => string;
}

/**
 * Commits the files a step declared and pushes the run branch.
 *
 * - Only the files `produces` matched are committed; everything else is reported, not added.
 * - The only ref it can push is `factory/run-<uuid>`. The incubator's default branch is not
 *   protected on a free plan (docs/operations/incubator-repo.md), so the guard lives here.
 * - The token reaches git through the child's environment, never argv, the remote URL or the
 *   agent's environment, and the agent session has ended before this runs.
 * - Hooks are switched off: the agent could have written one into the shared `.git` directory.
 */
export function createGitPublisher(options: GitPublisherOptions): ArtefactPublisher {
	const repo = Repo.parse(options.repo);
	const url = options.remoteUrl?.(repo) ?? `https://github.com/${repo}.git`;

	return {
		async publish(input) {
			const branch = assertRunBranch(input.runId, input.branch);
			const git = gitRunner(input.worktree, options.redact);

			const head = (await git(["symbolic-ref", "--short", "HEAD"])).trim();
			if (head !== branch) throw new Error(`the worktree is on "${head}", not "${branch}"`);

			const found = foundArtefacts(input.worktree, input.produces);
			const paths = found.map((f) => f.path);
			await git(["add", "--", ...paths]);

			const dirty = await git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
			const leftOut = changedPaths(dirty).filter((p) => !paths.includes(p));

			const staged = await git(["status", "--porcelain=v1", "-z", "--", ...paths]);
			if (staged.length > 0) {
				const types = [...new Set(found.map((f) => f.type))].join(", ");
				// `--only` commits just these paths, whatever else the agent staged.
				await git([
					"commit",
					"--only",
					"--no-verify",
					"-m",
					`Run ${input.runId}, step ${input.stepKey}: ${types}`,
					"--",
					...paths,
				]);
			}
			const commitSha = (await git(["rev-parse", "HEAD"])).trim();

			// Hash what is in the commit, not what is on disk, so the reference matches the push.
			const artefacts: ArtefactRef[] = [];
			for (const { type, path } of found) {
				const bytes = await git(["cat-file", "blob", `${commitSha}:${path}`], { binary: true });
				artefacts.push({
					type,
					repo,
					path,
					commitSha,
					contentHash: contentHashOf(bytes),
					ref: branch,
				});
			}

			await git(["push", "--porcelain", url, `${commitSha}:refs/heads/${branch}`], {
				token: options.token,
			});

			const result: PublishResult = { artefacts, leftOut };
			if (options.openPullRequest) {
				const types = [...new Set(found.map((f) => f.type))].join(", ");
				try {
					result.pullRequestUrl = await options.openPullRequest({
						branch,
						title: `Run ${input.runId.slice(0, 8)}: ${types}`,
						body: `Opened by the software factory for run ${input.runId}, step ${input.stepKey}. Read the document on the approval card in the dashboard; this pull request is for the diff.`,
					});
				} catch (err) {
					result.pullRequestError = options.redact(
						err instanceof Error ? err.message : String(err),
					);
				}
			}
			return result;
		},
	};
}

/** Accepts exactly the branch `ensureWorktree` makes for this run, and nothing else. */
function assertRunBranch(runId: string, branch: string): string {
	if (branch !== runBranch(runId)) {
		throw new Error(`refusing to push "${branch}": only the run branch ${runBranch(runId)}`);
	}
	return branch;
}

/** Paths from `git status --porcelain=v1 -z`. A rename lists its old path as a second entry. */
function changedPaths(porcelain: string): string[] {
	const entries = porcelain.split("\0").filter(Boolean);
	const paths: string[] = [];
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i] as string;
		paths.push(entry.slice(3));
		if (entry[0] === "R" || entry[0] === "C") i++;
	}
	return paths;
}

type GitRunner = {
	(args: string[]): Promise<string>;
	(args: string[], opts: { binary: true }): Promise<Buffer>;
	(args: string[], opts: { token: Secret }): Promise<string>;
};

function gitRunner(cwd: string, redact: (text: string) => string): GitRunner {
	const run = async (args: string[], opts?: { binary?: true; token?: Secret }) => {
		const env: Record<string, string> = {
			PATH: process.env.PATH ?? "",
			HOME: process.env.HOME ?? "",
			GIT_TERMINAL_PROMPT: "0",
			GIT_AUTHOR_NAME: FACTORY_NAME,
			GIT_AUTHOR_EMAIL: FACTORY_EMAIL,
			GIT_COMMITTER_NAME: FACTORY_NAME,
			GIT_COMMITTER_EMAIL: FACTORY_EMAIL,
		};
		const config: [string, string][] = [
			["core.hooksPath", "/dev/null"],
			["commit.gpgsign", "false"],
			["credential.helper", ""],
		];
		if (opts?.token) {
			const basic = Buffer.from(`x-access-token:${reveal(opts.token)}`).toString("base64");
			config.push(["http.extraHeader", `Authorization: Basic ${basic}`]);
		}
		config.forEach(([key, value], i) => {
			env[`GIT_CONFIG_KEY_${i}`] = key;
			env[`GIT_CONFIG_VALUE_${i}`] = value;
		});
		env.GIT_CONFIG_COUNT = String(config.length);

		try {
			const { stdout } = await exec("git", ["--literal-pathspecs", ...args], {
				cwd,
				env,
				encoding: opts?.binary ? "buffer" : "utf8",
				maxBuffer: MAX_BLOB_BYTES,
			});
			return stdout;
		} catch (err) {
			// The first line names the failing git command; stderr says why. Neither holds the
			// token, but scrub anyway.
			const stderr = String((err as { stderr?: unknown }).stderr ?? "").trim();
			throw new Error(redact(`git ${args[0]} failed: ${stderr}`.slice(0, 1000)));
		}
	};
	return run as GitRunner;
}
