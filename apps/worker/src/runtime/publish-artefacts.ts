import { createHash } from "node:crypto";
import type { ArtefactRef, ProducedArtefact } from "@factory/contracts";
import type { Secret } from "@factory/secrets";
import { type GitRunner, gitRunner } from "./git-runner.ts";
import { Repo } from "./github-api.ts";
import { foundArtefacts } from "./produces.ts";
import type { PullRequestOpener } from "./pull-request.ts";
import { runBranch } from "./worktree.ts";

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
			const leftOut = await commitDeclared(git, input, found);
			const commitSha = (await git(["rev-parse", "HEAD"])).trim();
			const artefacts = await referencesAt(git, { found, repo, branch, commitSha });

			await git(["push", "--porcelain", url, `${commitSha}:refs/heads/${branch}`], {
				token: options.token,
			});

			const result: PublishResult = { artefacts, leftOut };
			if (options.openPullRequest) {
				Object.assign(result, await openPullRequest({ options, branch, input, found }));
			}
			return result;
		},
	};
}

type Found = ReturnType<typeof foundArtefacts>;

const typesOf = (found: Found): string => [...new Set(found.map((f) => f.type))].join(", ");

/**
 * Stages and commits only the declared files, and returns the other changed paths, which stay
 * uncommitted.
 */
async function commitDeclared(
	git: GitRunner,
	input: PublishInput,
	found: Found,
): Promise<string[]> {
	const paths = found.map((f) => f.path);
	await git(["add", "--", ...paths]);

	const leftOut = await uncommittedOutside(git, paths);
	const staged = await git(["status", "--porcelain=v1", "-z", "--", ...paths]);
	if (staged.length > 0) {
		// `--only` commits just these paths, whatever else the agent staged.
		const message = `Run ${input.runId}, step ${input.stepKey}: ${typesOf(found)}`;
		await git(["commit", "--only", "--no-verify", "-m", message, "--", ...paths]);
	}
	return leftOut;
}

/** Changed paths other than the declared ones. */
async function uncommittedOutside(git: GitRunner, declared: string[]): Promise<string[]> {
	const dirty = await git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
	return changedPaths(dirty).filter((p) => !declared.includes(p));
}

/** Hashes what is in the commit, not what is on disk, so the reference matches the push. */
async function referencesAt(
	git: GitRunner,
	commit: { found: Found; repo: string; branch: string; commitSha: string },
): Promise<ArtefactRef[]> {
	const { found, repo, branch, commitSha } = commit;
	const hashOf = async (path: string) =>
		contentHashOf(await git(["cat-file", "blob", `${commitSha}:${path}`], { binary: true }));
	return Promise.all(
		found.map(async ({ type, path }) => ({
			type,
			repo,
			path,
			commitSha,
			contentHash: await hashOf(path),
			ref: branch,
		})),
	);
}

/** The pull request is a convenience: a failure to open one is reported, not thrown. */
async function openPullRequest(run: {
	options: GitPublisherOptions;
	branch: string;
	input: PublishInput;
	found: Found;
}): Promise<Pick<PublishResult, "pullRequestUrl" | "pullRequestError">> {
	const { options, branch, input, found } = run;
	try {
		const pullRequestUrl = await options.openPullRequest?.({
			branch,
			title: `Run ${input.runId.slice(0, 8)}: ${typesOf(found)}`,
			body: `Opened by the software factory for run ${input.runId}, step ${input.stepKey}. Read the document on the approval card in the dashboard; this pull request is for the diff.`,
		});
		return { pullRequestUrl };
	} catch (err) {
		return { pullRequestError: options.redact(err instanceof Error ? err.message : String(err)) };
	}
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
