// A small stand-in for the parts of the GitHub REST API the artefact resolver uses. History is
// per path: each commit either holds the file's content or deletes it.
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";

export interface FakeGitHub {
	url: string;
	/** Every Authorization header received, to check the token goes only where it should. */
	authHeaders: string[];
	requests: string[];
	/** Adds a commit for the path; `null` content deletes the file. Returns the commit SHA. */
	commit(repo: string, path: string, content: string | null): string;
	/** Makes every call answer with this status, to test failures. */
	failWith(status: number | null): void;
	close(): Promise<void>;
}

export async function startFakeGitHub(token: string): Promise<FakeGitHub> {
	const history = new Map<string, { sha: string; content: string | null }[]>();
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
			const list = history.get(`${commits[1]}:${url.searchParams.get("path")}`) ?? [];
			const latest = list.at(-1);
			res.writeHead(200, { "content-type": "application/json" });
			return void res.end(JSON.stringify(latest ? [{ sha: latest.sha }] : []));
		}
		const contents = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(url.pathname);
		if (contents) {
			const path = decodeURIComponent(contents[2] ?? "");
			const list = history.get(`${contents[1]}:${path}`) ?? [];
			const found = list.find((c) => c.sha === url.searchParams.get("ref"));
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
		commit(repo, path, content) {
			const sha = createHash("sha1").update(`${repo}${path}${counter++}`).digest("hex");
			const key = `${repo}:${path}`;
			history.set(key, [...(history.get(key) ?? []), { sha, content }]);
			return sha;
		},
		failWith(status) {
			failing = status;
		},
		close: () => new Promise((resolve) => server.close(() => resolve())),
	};
}
