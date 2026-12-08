import { z } from "zod";
import type { GitHubApi } from "./github-api.ts";
import type { PullClient } from "./merge-pull.ts";

const PullShape = z.object({
	number: z.int(),
	html_url: z.url(),
	state: z.enum(["open", "closed"]),
	merged_at: z.string().nullable(),
	merge_commit_sha: z.string().nullable(),
	head: z.object({ sha: z.string() }),
});

/** The GitHub REST implementation. */
export function createPullClient(github: GitHubApi): PullClient {
	return {
		async find(branch) {
			const query = new URLSearchParams({
				state: "all",
				head: `${github.owner}:${branch}`,
				sort: "created",
				direction: "desc",
				per_page: "1",
			});
			const [pull] = z.array(PullShape).parse(await github.call("GET", `/pulls?${query}`));
			if (!pull) return null;
			const merged = pull.merged_at !== null;
			return {
				number: pull.number,
				url: pull.html_url,
				state: pull.state,
				merged,
				headSha: pull.head.sha,
				mergeCommitSha: merged ? pull.merge_commit_sha : null,
			};
		},
		async squashMerge(pull, expectedHead) {
			const result = z.object({ sha: z.string() }).parse(
				await github.call("PUT", `/pulls/${pull.number}/merge`, {
					merge_method: "squash",
					sha: expectedHead,
				}),
			);
			return { mergeCommitSha: result.sha };
		},
	};
}
