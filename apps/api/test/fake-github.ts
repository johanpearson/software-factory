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
	commit(repo: string, path: string, content: string | null, branch?: string): string;
	/** Deletes a branch. Its commits can still be read by SHA. */
	dropBranch(repo: string, branch: string): void;
	/** Makes every call answer with this status, to test failures. */
	failWith(status: number | null): void;
	close(): Promise<void>;
}

interface Commit {
	sha: string;
	content: string | null;
}

export async function startFakeGitHub(token: string): Promise<FakeGitHub> {
	// repo:branch:path -> commits touching the path on that branch, oldest first
	const history = new Map<string, Commit[]>();
	const branches = new Map<string, Set<string>>();
	// repo:path:sha -> commit, whatever happened to its branch
	const bySha = new Map<string, Commit>();
	const authHeaders: string[] = [];
	const requests: string[] = [];
	let failing: number | null = null;
	let counter = 0;

	const server: Server = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://fake");
		requests.push(`${req.method} ${url.pathname}${url.search}`);
		authHeaders.push(String(req.headers.authorization));
		if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end();
		if (failing) return void res.writeHead(failing).end();

		const commits = /^\/repos\/([^/]+\/[^/]+)\/commits$/.exec(url.pathname);
		if (commits) {
			const repo = commits[1] as string;
			// Without `sha`, GitHub lists the default branch.
			const branch = url.searchParams.get("sha") ?? DEFAULT_BRANCH;
			// An unknown branch is a 404, not an empty list.
			if (!branches.get(repo)?.has(branch)) return void res.writeHead(404).end();
			const list = history.get(`${repo}:${branch}:${url.searchParams.get("path")}`) ?? [];
			const latest = list.at(-1);
			res.writeHead(200, { "content-type": "application/json" });
			return void res.end(JSON.stringify(latest ? [{ sha: latest.sha }] : []));
		}
		const contents = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(url.pathname);
		if (contents) {
			const path = decodeURIComponent(contents[2] ?? "");
			const found = bySha.get(`${contents[1]}:${path}:${url.searchParams.get("ref")}`);
			if (found?.content == null) return void res.writeHead(404).end();
			res.writeHead(200, { "content-type": "text/plain" });
			return void res.end(found.content);
		}
		res.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("no port");

	return {
		url: `http://127.0.0.1:${address.port}`,
		authHeaders,
		requests,
		commit(repo, path, content, branch = DEFAULT_BRANCH) {
			const sha = createHash("sha1").update(`${repo}${branch}${path}${counter++}`).digest("hex");
			const entry = { sha, content };
			const key = `${repo}:${branch}:${path}`;
			history.set(key, [...(history.get(key) ?? []), entry]);
			bySha.set(`${repo}:${path}:${sha}`, entry);
			branches.set(repo, (branches.get(repo) ?? new Set()).add(branch));
			return sha;
		},
		dropBranch(repo, branch) {
			branches.get(repo)?.delete(branch);
			for (const key of [...history.keys()]) {
				if (key.startsWith(`${repo}:${branch}:`)) history.delete(key);
			}
		},
		failWith(status) {
			failing = status;
		},
		close: () => new Promise((resolve) => server.close(() => resolve())),
	};
}
