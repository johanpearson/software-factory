// Opens the pull request that lets the operator read a run's diff on GitHub (#87). The base branch
// is read from the repository, never taken from the caller, and only a run branch can be the
// head, so this cannot be pointed at anything else.
import { z } from "zod";
import { createGitHubApi, type GitHubApiOptions } from "./github-api.ts";
import { runBranchOnly } from "./run-branch-only.ts";

export interface PullRequestInput {
	/** The run branch that was just pushed. */
	branch: string;
	title: string;
	body: string;
}

/** Returns the URL of the open pull request for the branch, creating it if there is none. */
export type PullRequestOpener = (input: PullRequestInput) => Promise<string>;

export type PullRequestOptions = GitHubApiOptions;

export function createPullRequestOpener(options: PullRequestOptions): PullRequestOpener {
	const github = createGitHubApi(options);

	return async ({ branch, title, body }) => {
		runBranchOnly(branch);
		const base = await github.defaultBranch();

		const query = new URLSearchParams({ state: "open", head: `${github.owner}:${branch}`, base });
		const existing = z
			.array(z.object({ html_url: z.url() }))
			.parse(await github.call("GET", `/pulls?${query}`));
		if (existing[0]) return existing[0].html_url;

		const created = z
			.object({ html_url: z.url() })
			.parse(await github.call("POST", "/pulls", { title, body, head: branch, base }));
		return created.html_url;
	};
}
