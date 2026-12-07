import { type ArtefactResolver, ArtefactVerificationError, contentHashOf } from "@factory/engine";

const API_VERSION = "2022-11-28";
const TIMEOUT_MS = 10_000;
// Lifecycle documents are markdown. A larger file is a mistake or an attack on the approval view.
export const MAX_ARTEFACT_BYTES = 1024 * 1024;

// One definition, in the engine, which also checks bytes against recorded hashes.
export { contentHashOf };

function isBranchName(name: string): boolean {
	return /^[A-Za-z0-9._/-]{1,250}$/.test(name) && !/^[-/]|\.\.|\/\/|\/$/.test(name);
}

export interface ArtefactContentReader {
	/** The file's bytes at exactly this commit, or null if the commit has no such file. */
	read(ref: { repo: string; path: string; commitSha: string }): Promise<Buffer | null>;
}

export interface GitHubArtefactsOptions {
	/** A fine-grained, read-only token (Contents: read). Only ever sent to `baseUrl`. */
	token: string;
	/** "owner/name". Any other repo is refused, so the token cannot be aimed elsewhere. */
	allowedRepos: readonly string[];
	/** Tests point this at a fake server. */
	baseUrl?: string;
}

/**
 * Reads artefacts from GitHub over the REST API with a read-only token (decision on #47: API,
 * not a local clone). Errors carry the status and the repo path, never the token.
 */
export class GitHubArtefacts implements ArtefactResolver, ArtefactContentReader {
	readonly #token: string;
	readonly #allowed: ReadonlySet<string>;
	readonly #baseUrl: string;

	constructor(options: GitHubArtefactsOptions) {
		this.#token = options.token;
		this.#allowed = new Set(options.allowedRepos);
		this.#baseUrl = (options.baseUrl ?? "https://api.github.com").replace(/\/+$/, "");
	}

	/**
	 * The latest commit that touched the path, and the file's hash at that commit. With a `ref`
	 * (a run branch) the branch is watched; if it no longer exists, as after a merge that deleted
	 * it, the default branch is checked instead, where the merged file now lives.
	 */
	async current(ref: { repo: string; path: string; ref?: string }) {
		const path = this.#checked(ref);
		if (ref.ref !== undefined) {
			const onBranch = await this.#latest(ref.repo, path, ref.ref);
			if (onBranch) return onBranch;
		}
		return this.#latest(ref.repo, path, undefined);
	}

	async #latest(repo: string, path: string, branch: string | undefined) {
		const sha = branch === undefined ? "" : `sha=${encodeURIComponent(branch)}&`;
		const commits = await this.#get(
			`/repos/${repo}/commits?${sha}path=${encodeURIComponent(path)}&per_page=1`,
			"application/vnd.github+json",
		);
		if (!commits) return null;
		const [latest] = (await commits.json()) as { sha?: unknown }[];
		if (typeof latest?.sha !== "string") return null;
		// Read at that commit, not at the branch head, so the SHA and the hash describe one version.
		const bytes = await this.read({ repo, path, commitSha: latest.sha });
		// The latest commit touching a path can be the one that deleted it.
		return bytes ? { commitSha: latest.sha, contentHash: contentHashOf(bytes) } : null;
	}

	async read(ref: { repo: string; path: string; commitSha: string }): Promise<Buffer | null> {
		const path = this.#checked(ref);
		const res = await this.#get(
			`/repos/${ref.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref.commitSha)}`,
			"application/vnd.github.raw+json",
		);
		if (!res) return null;
		const declared = Number(res.headers.get("content-length") ?? 0);
		if (declared > MAX_ARTEFACT_BYTES) throw this.#tooLarge(ref);
		const bytes = Buffer.from(await res.arrayBuffer());
		if (bytes.byteLength > MAX_ARTEFACT_BYTES) throw this.#tooLarge(ref);
		return bytes;
	}

	#tooLarge(ref: { repo: string; path: string }) {
		return new ArtefactVerificationError(
			`${ref.repo}:${ref.path} is larger than ${MAX_ARTEFACT_BYTES} bytes`,
		);
	}

	/** Validates the reference before any request. Returns the path. */
	#checked(ref: { repo: string; path: string; ref?: string }): string {
		// The ref goes into a query string; allow only what a branch name needs.
		if (ref.ref !== undefined && !isBranchName(ref.ref)) {
			throw new ArtefactVerificationError(`${ref.ref.slice(0, 40)} is not a valid branch name`);
		}
		if (!this.#allowed.has(ref.repo)) {
			throw new ArtefactVerificationError(`repository ${ref.repo} is not configured for artefacts`);
		}
		const segments = ref.path.split("/");
		if (segments.some((s) => s === "" || s === "." || s === "..")) {
			throw new ArtefactVerificationError(`${ref.path} is not a repository-relative path`);
		}
		return ref.path;
	}

	/** Null on 404; anything else that is not 2xx throws, with the status and no credentials. */
	async #get(url: string, accept: string): Promise<Response | null> {
		let res: Response;
		try {
			res = await fetch(`${this.#baseUrl}${url}`, {
				headers: {
					authorization: `Bearer ${this.#token}`,
					accept,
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
}
