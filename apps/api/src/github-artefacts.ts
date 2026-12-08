import { type ArtefactResolver, ArtefactVerificationError, contentHashOf } from "@factory/engine";
import { type ArtefactRef, checkedRef } from "./artefact-ref.ts";
import { type GitHubConnection, githubGet } from "./github-http.ts";

// Lifecycle documents are markdown. A larger file is a mistake or an attack on the approval view.
export const MAX_ARTEFACT_BYTES = 1024 * 1024;

// One definition, in the engine, which also checks bytes against recorded hashes.
export { contentHashOf };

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
	readonly #connection: GitHubConnection;
	readonly #allowed: ReadonlySet<string>;

	constructor(options: GitHubArtefactsOptions) {
		this.#allowed = new Set(options.allowedRepos);
		this.#connection = {
			token: options.token,
			baseUrl: (options.baseUrl ?? "https://api.github.com").replace(/\/+$/, ""),
		};
	}

	/**
	 * The latest commit that touched the path, and the file's hash at that commit. With a `ref`
	 * (a run branch) the branch is watched; if it no longer exists, as after a merge that deleted
	 * it, the default branch is checked instead, where the merged file now lives.
	 */
	async current(ref: ArtefactRef) {
		const path = checkedRef(this.#allowed, ref);
		if (ref.ref !== undefined) {
			const onBranch = await this.#latest({ repo: ref.repo, path, branch: ref.ref });
			if (onBranch) return onBranch;
		}
		return this.#latest({ repo: ref.repo, path });
	}

	async #latest(where: { repo: string; path: string; branch?: string }) {
		const { repo, path, branch } = where;
		const sha = branch === undefined ? "" : `sha=${encodeURIComponent(branch)}&`;
		const commits = await githubGet(this.#connection, {
			url: `/repos/${repo}/commits?${sha}path=${encodeURIComponent(path)}&per_page=1`,
			accept: "application/vnd.github+json",
		});
		if (!commits) return null;
		const [latest] = (await commits.json()) as { sha?: unknown }[];
		if (typeof latest?.sha !== "string") return null;
		// Read at that commit, not at the branch head, so the SHA and the hash describe one version.
		const bytes = await this.read({ repo, path, commitSha: latest.sha });
		// The latest commit touching a path can be the one that deleted it.
		return bytes ? { commitSha: latest.sha, contentHash: contentHashOf(bytes) } : null;
	}

	async read(ref: { repo: string; path: string; commitSha: string }): Promise<Buffer | null> {
		const path = checkedRef(this.#allowed, ref);
		const res = await githubGet(this.#connection, {
			url: `/repos/${ref.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref.commitSha)}`,
			accept: "application/vnd.github.raw+json",
		});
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
}
