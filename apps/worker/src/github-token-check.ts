import { reveal, type Secret } from "@factory/secrets";

const GITHUB_API = "https://api.github.com";
const TIMEOUT_MS = 10_000;

export type TokenCheck =
	| { ok: true }
	/** GitHub answered and the token cannot do the job. Will not fix itself. */
	| { ok: false; problem: string }
	/** GitHub did not answer. Worth a warning, not a stop. */
	| { ok: "unknown"; reason: string };

/** The verdict a status code alone gives, or null when the body must be read. */
function judgeStatus(response: Response, repo: string): TokenCheck | null {
	const { status } = response;
	if (status === 401) {
		return {
			ok: false,
			problem:
				"GitHub rejected FACTORY_WORKER_GITHUB_TOKEN (401). It is expired, revoked or copied wrongly: create a new one and replace it in worker.env",
		};
	}
	if (status === 404 || status === 403) {
		return {
			ok: false,
			problem: `the token cannot see ${repo} (${status}). Limit it to that repository, with Contents and Pull requests read and write`,
		};
	}
	if (!response.ok) return { ok: "unknown", reason: `GitHub answered ${status}` };
	return null;
}

/**
 * Asks GitHub once whether the push token can see the incubator and write to it. A wrong token
 * otherwise shows up only when a step finishes, as git's "could not read Username", which does
 * not say the token was the problem. The token is sent only to api.github.com.
 */
export async function checkPushToken(options: {
	repo: string;
	token: Secret;
	fetch?: typeof fetch;
}): Promise<TokenCheck> {
	const doFetch = options.fetch ?? fetch;
	let response: Response;
	try {
		response = await doFetch(`${GITHUB_API}/repos/${options.repo}`, {
			headers: {
				authorization: `Bearer ${reveal(options.token)}`,
				accept: "application/vnd.github+json",
				"x-github-api-version": "2022-11-28",
			},
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch (err) {
		return { ok: "unknown", reason: err instanceof Error ? err.message : "request failed" };
	}
	const early = judgeStatus(response, options.repo);
	if (early) return early;
	const body = (await response.json().catch(() => null)) as {
		permissions?: { push?: boolean };
	} | null;
	if (body?.permissions?.push === true) return { ok: true };
	return {
		ok: false,
		problem: `the token can read ${options.repo} but not write to it. Give it Contents: read and write`,
	};
}
