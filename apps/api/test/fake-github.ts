// A small stand-in for the parts of the GitHub REST API the artefact resolver uses. History is per
// branch and path: each commit either holds the file's content or deletes it. A branch exists once
// it has a commit and stops existing when it is dropped, as after a pull request is merged and its
// branch deleted. Commits stay readable by SHA either way, as they do through a pull request's refs.
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";

export const DEFAULT_BRANCH = "main";

export interface FakeGitHub {
	url: string;
	/** Every Authorization header received, to check the token goes only where it should. */
	authHeaders: string[];
	requests: string[];
	/**
	 * Adds a commit for the path on a branch (the default branch unless given); `null` content
	 * deletes the file. Returns the commit SHA.
	 */
	commit(file: FileRef, content: string | null): string;
	/** Deletes a branch. Its commits can still be read by SHA. */
	dropBranch(branch: BranchRef): void;
	/** Makes every call answer with this status, to test failures. */
	failWith(status: number | null): void;
	close(): Promise<void>;
}

export interface BranchRef {
	repo: string;
	branch: string;
}

export interface FileRef {
	repo: string;
	path: string;
	/** Defaults to the default branch. */
	branch?: string;
}

interface Commit {
	sha: string;
	content: string | null;
}

/** The repositories' history: what each branch holds, and every commit by SHA. */
class CommitStore {
	// repo:branch:path -> commits touching the path on that branch, oldest first
	readonly #history = new Map<string, Commit[]>();
	readonly #branches = new Map<string, Set<string>>();
	// repo:path:sha -> commit, whatever happened to its branch
	readonly #bySha = new Map<string, Commit>();
	#counter = 0;

	commit(file: FileRef, content: string | null): string {
		const { repo, path, branch = DEFAULT_BRANCH } = file;
		const sha = createHash("sha1")
			.update(`${repo}${branch}${path}${this.#counter++}`)
			.digest("hex");
		const entry = { sha, content };
		const key = `${repo}:${branch}:${path}`;
		this.#history.set(key, [...(this.#history.get(key) ?? []), entry]);
		this.#bySha.set(`${repo}:${path}:${sha}`, entry);
		this.#branches.set(repo, (this.#branches.get(repo) ?? new Set()).add(branch));
		return sha;
	}

	dropBranch({ repo, branch }: BranchRef): void {
		this.#branches.get(repo)?.delete(branch);
		for (const key of [...this.#history.keys()]) {
			if (key.startsWith(`${repo}:${branch}:`)) this.#history.delete(key);
		}
	}

	/** The newest commit on the branch for the path; undefined if none; null if no such branch. */
	latest(file: Required<FileRef>): Commit | undefined | null {
		const { repo, branch, path } = file;
		if (!this.#branches.get(repo)?.has(branch)) return null;
		return this.#history.get(`${repo}:${branch}:${path}`)?.at(-1);
	}

	atSha(file: Required<Omit<FileRef, "branch">> & { sha: string }): Commit | undefined {
		const { repo, path, sha } = file;
		return this.#bySha.get(`${repo}:${path}:${sha}`);
	}
}

type Reply = { status: number; type?: string; body?: string };
const NOT_FOUND: Reply = { status: 404 };

function listCommits(store: CommitStore, repo: string, url: URL): Reply {
	// Without `sha`, GitHub lists the default branch.
	const branch = url.searchParams.get("sha") ?? DEFAULT_BRANCH;
	const latest = store.latest({ repo, branch, path: url.searchParams.get("path") ?? "" });
	// An unknown branch is a 404, not an empty list.
	if (latest === null) return NOT_FOUND;
	return {
		status: 200,
		type: "application/json",
		body: JSON.stringify(latest ? [{ sha: latest.sha }] : []),
	};
}

function readContents(store: CommitStore, repo: string, url: URL, encodedPath: string): Reply {
	const path = decodeURIComponent(encodedPath);
	const found = store.atSha({ repo, path, sha: url.searchParams.get("ref") ?? "" });
	if (found?.content == null) return NOT_FOUND;
	return { status: 200, type: "text/plain", body: found.content };
}

function route(store: CommitStore, url: URL): Reply {
	const commits = /^\/repos\/([^/]+\/[^/]+)\/commits$/.exec(url.pathname);
	if (commits) return listCommits(store, commits[1] as string, url);
	const contents = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(url.pathname);
	if (contents) return readContents(store, contents[1] as string, url, contents[2] as string);
	return NOT_FOUND;
}

export async function startFakeGitHub(token: string): Promise<FakeGitHub> {
	const store = new CommitStore();
	const authHeaders: string[] = [];
	const requests: string[] = [];
	let failing: number | null = null;

	const server: Server = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://fake");
		requests.push(`${req.method} ${url.pathname}${url.search}`);
		authHeaders.push(String(req.headers.authorization));
		if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end();
		if (failing) return void res.writeHead(failing).end();
		const reply = route(store, url);
		res.writeHead(reply.status, reply.type ? { "content-type": reply.type } : {}).end(reply.body);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("no port");

	return {
		url: `http://127.0.0.1:${address.port}`,
		authHeaders,
		requests,
		commit: (file, content) => store.commit(file, content),
		dropBranch: (branch) => store.dropBranch(branch),
		failWith(status) {
			failing = status;
		},
		close: () => new Promise((resolve) => server.close(() => resolve())),
	};
}
