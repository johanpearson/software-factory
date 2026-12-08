// The one place the worker talks to api.github.com. The token goes only there, and the repository
// is validated once, so paths built from it cannot point elsewhere.
import { reveal, type Secret } from "@factory/secrets";
import { z } from "zod";

const GITHUB_API = "https://api.github.com";
const TIMEOUT_MS = 15_000;

/** A GitHub "owner/name". The repo only ever becomes part of a URL we build, never a shell word. */
export const Repo = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);

export interface GitHubApiOptions {
	/** "owner/name" of the incubator. */
	repo: string;
	token: Secret;
	/** Scrubs GitHub's answer before it goes into an error. */
	redact: (text: string) => string;
	fetch?: typeof fetch;
}

export interface GitHubApi {
	repo: string;
	owner: string;
	call(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<unknown>;
	/** Read every time: the operator may rename the default branch. */
	defaultBranch(): Promise<string>;
}

export function createGitHubApi(options: GitHubApiOptions): GitHubApi {
	const repo = Repo.parse(options.repo);
	const doFetch = options.fetch ?? fetch;

	async function call(method: "GET" | "POST" | "PUT", path: string, body?: unknown) {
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

	return {
		repo,
		owner: repo.split("/")[0] as string,
		call,
		async defaultBranch() {
			const parsed = z.object({ default_branch: z.string().min(1) }).parse(await call("GET", ""));
			return parsed.default_branch;
		},
	};
}
