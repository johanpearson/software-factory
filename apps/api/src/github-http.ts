import { ArtefactVerificationError } from "@factory/engine";

const API_VERSION = "2022-11-28";
const TIMEOUT_MS = 10_000;

export interface GitHubConnection {
	/** A fine-grained, read-only token. Only ever sent to `baseUrl`. */
	token: string;
	baseUrl: string;
}

export interface GitHubRequest {
	/** Path and query, starting with `/`. */
	url: string;
	accept: string;
}

/** Null on 404; anything else that is not 2xx throws, with the status and no credentials. */
export async function githubGet(
	connection: GitHubConnection,
	request: GitHubRequest,
): Promise<Response | null> {
	let res: Response;
	try {
		res = await fetch(`${connection.baseUrl}${request.url}`, {
			headers: {
				authorization: `Bearer ${connection.token}`,
				accept: request.accept,
				"x-github-api-version": API_VERSION,
				"user-agent": "software-factory",
			},
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch {
		// The underlying error can echo request details; say only that GitHub was unreachable.
		throw new ArtefactVerificationError("GitHub could not be reached");
	}
	if (res.status === 404) return null;
	if (!res.ok) throw new ArtefactVerificationError(`GitHub answered ${res.status}`);
	return res;
}
