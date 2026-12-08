// New run branches start from the incubator's default branch as GitHub has it now. Without this a
// worktree branches from the checkout's local HEAD, which never sees merged runs, so a later
// workflow could not read what an earlier one had approved.
import type { Secret } from "@factory/secrets";
import { gitRunner } from "./git-runner.ts";
import type { GitHubApi } from "./github-api.ts";

/** Fetches the default branch into the checkout and returns the ref new run branches start from. */
export type BaseRefresher = (repoDir: string) => Promise<string>;

export interface BaseRefresherOptions {
	github: Pick<GitHubApi, "repo" | "defaultBranch">;
	token: Secret;
	redact: (text: string) => string;
	/** For tests: where to fetch from instead of GitHub. */
	remoteUrl?: (repo: string) => string;
}

// The name reaches git as an argument; refuse anything that could be read as an option.
const SAFE_BRANCH = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,249}$/;

export function createBaseRefresher(options: BaseRefresherOptions): BaseRefresher {
	const { github, token, redact } = options;
	const url = options.remoteUrl?.(github.repo) ?? `https://github.com/${github.repo}.git`;
	return async (repoDir) => {
		const branch = await github.defaultBranch();
		if (!SAFE_BRANCH.test(branch)) throw new Error(`refusing the default branch name "${branch}"`);
		const ref = `refs/remotes/origin/${branch}`;
		await gitRunner(repoDir, redact)(["fetch", "--quiet", url, `+refs/heads/${branch}:${ref}`], {
			token,
		});
		return ref;
	};
}
