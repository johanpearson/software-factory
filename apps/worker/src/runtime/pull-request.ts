// Opens the pull request that lets the operator read a run's diff on GitHub (#87). The token goes
// only to api.github.com. The base branch is read from the repository, never taken from the
// caller, and only a run branch can be the head, so this cannot be pointed at anything else.
import { reveal, type Secret } from "@factory/secrets";
import { z } from "zod";
import { runBranchOnly } from "./run-branch-only.ts";

const GITHUB_API = "https://api.github.com";
const TIMEOUT_MS = 15_000;
const Repo = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);

export interface PullRequestInput {
	/** The run branch that was just pushed. */
	branch: string;
	title: string;
	body: string;
}

/** Returns the URL of the open pull request for the branch, creating it if there is none. */
export type PullRequestOpener = (input: PullRequestInput) => Promise<string>;

export interface PullRequestOptions {
	/** "owner/name" of the incubator. */
	repo: string;
	token: Secret;
	/** Scrubs GitHub's answer before it goes into an error. */
	redact: (text: string) => string;
	fetch?: typeof fetch;
}

export function createPullRequestOpener(options: PullRequestOptions): PullRequestOpener {
	const repo = Repo.parse(options.repo);
	const owner = repo.split("/")[0] as string;
	const doFetch = options.fetch ?? fetch;

	async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
		const response = await doFetch(`${GITHUB_API}/repos/${repo}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${reveal(options.token)}`,
				accept: "application/vnd.github+json",
				"x-github-api-version": "2022-11-28",
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) {
			const detail = options.redact((await response.text().catch(() => "")).slice(0, 300));
			throw new Error(`GitHub answered ${response.status} for ${method} ${path}: ${detail}`);
		}
		return response.json();
	}

	return async ({ branch, title, body }) => {
		runBranchOnly(branch);
		// Read it every time: the operator may rename the default branch.
		const { default_branch: base } = z
			.object({ default_branch: z.string().min(1) })
			.parse(await call("GET", ""));

		const query = new URLSearchParams({ state: "open", head: `${owner}:${branch}`, base });
		const existing = z
			.array(z.object({ html_url: z.url() }))
			.parse(await call("GET", `/pulls?${query}`));
		if (existing[0]) return existing[0].html_url;

		const created = z
			.object({ html_url: z.url() })
			.parse(await call("POST", "/pulls", { title, body, head: branch, base }));
		return created.html_url;
	};
}
