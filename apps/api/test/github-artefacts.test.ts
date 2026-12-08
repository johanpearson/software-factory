import { Writable } from "node:stream";
import { ArtefactContent } from "@factory/contracts";
import { type Actor, WorkflowEngine } from "@factory/engine";
import { createLogger, Redactor } from "@factory/secrets";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { AuthModule } from "../src/auth/index.ts";
import { contentHashOf, GitHubArtefacts, MAX_ARTEFACT_BYTES } from "../src/github-artefacts.ts";
import { type FakeGitHub, startFakeGitHub } from "./fake-github.ts";

const TOKEN = "github_pat_test_token_0123456789abcdef";
const REPO = "owner/incubator";
const operator: Actor = { type: "operator", id: "operator" };
const worker: Actor = { type: "worker", id: "11111111-1111-4111-8111-111111111111" };
const actors: Record<string, Actor> = { operator, worker };
const auth: AuthModule = {
	authenticate: async (req) => {
		const actor = actors[String(req.headers["x-test-actor"])];
		return actor ? { actor, credential: { kind: "token" } } : null;
	},
	registerRoutes: () => {},
};
const asOperator = { "x-test-actor": "operator" };

let github: FakeGitHub;
let resolver: GitHubArtefacts;
let engine: WorkflowEngine;
let app: FastifyInstance;
let bareApp: FastifyInstance;
let owner: pg.Client;

beforeAll(async () => {
	github = await startFakeGitHub(TOKEN);
	resolver = new GitHubArtefacts({ token: TOKEN, allowedRepos: [REPO], baseUrl: github.url });
	engine = new WorkflowEngine({
		connectionString: inject("appUrl"),
		pollingIntervalSeconds: 0.5,
		artefactResolver: resolver,
	});
	await engine.start();
	app = buildApp({ engine, auth, artefacts: resolver });
	bareApp = buildApp({ engine, auth });
	owner = new pg.Client({ connectionString: inject("ownerUrl") });
	await owner.connect();
});

afterAll(async () => {
	await app?.close();
	await bareApp?.close();
	await engine?.stop();
	await github?.close();
	await owner?.end();
});

let n = 0;
const nextPath = () => `ideas/i${n++}/opportunity-assessment.md`;

describe("GitHubArtefacts.current", () => {
	it("returns the latest commit touching the path and the hash of the file at it", async () => {
		const path = nextPath();
		github.commit(REPO, path, "first");
		const sha = github.commit(REPO, path, "second");
		expect(await resolver.current({ repo: REPO, path })).toEqual({
			commitSha: sha,
			contentHash: contentHashOf(Buffer.from("second")),
		});
	});

	it("answers null for a path that never existed or was deleted", async () => {
		const path = nextPath();
		expect(await resolver.current({ repo: REPO, path })).toBeNull();
		github.commit(REPO, path, "here");
		github.commit(REPO, path, null);
		expect(await resolver.current({ repo: REPO, path })).toBeNull();
	});

	it("hashes as sha256: plus hex of the bytes", () => {
		expect(contentHashOf(Buffer.from("abc"))).toBe(
			"sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
	});
});

const RUN_BRANCH = "factory/run-0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";

// The worker pushes to a run branch and opens a pull request, so until it is merged the document
// is on that branch and not on the default one (#107).
describe("GitHubArtefacts.current on a run branch", () => {
	it("finds a document that exists only on the branch it is told to watch", async () => {
		const path = nextPath();
		const sha = github.commit(REPO, path, "draft", RUN_BRANCH);
		expect(await resolver.current({ repo: REPO, path, ref: RUN_BRANCH })).toEqual({
			commitSha: sha,
			contentHash: contentHashOf(Buffer.from("draft")),
		});
		// Without the branch it looks at the default one, where the file is not.
		expect(await resolver.current({ repo: REPO, path })).toBeNull();
	});

	it("reports the newest commit on that branch, not the default branch's", async () => {
		const path = nextPath();
		github.commit(REPO, path, "on main");
		github.commit(REPO, path, "first draft", RUN_BRANCH);
		const edited = github.commit(REPO, path, "edited in review", RUN_BRANCH);
		expect(await resolver.current({ repo: REPO, path, ref: RUN_BRANCH })).toMatchObject({
			commitSha: edited,
		});
	});

	it("asks GitHub for that branch with the sha parameter", async () => {
		const path = nextPath();
		github.commit(REPO, path, "x", RUN_BRANCH);
		github.requests.length = 0;
		await resolver.current({ repo: REPO, path, ref: RUN_BRANCH });
		expect(github.requests[0]).toContain(`sha=${encodeURIComponent(RUN_BRANCH)}`);
	});

	// The pull request is merged and GitHub deletes the branch before the operator decides.
	it("falls back to the default branch when the branch is gone", async () => {
		const path = nextPath();
		github.commit(REPO, path, "final", RUN_BRANCH);
		const merged = github.commit(REPO, path, "final");
		github.dropBranch(REPO, RUN_BRANCH);
		expect(await resolver.current({ repo: REPO, path, ref: RUN_BRANCH })).toEqual({
			commitSha: merged,
			contentHash: contentHashOf(Buffer.from("final")),
		});
	});

	it("answers null when the branch is gone and the file never reached the default branch", async () => {
		const path = nextPath();
		github.commit(REPO, path, "lost", RUN_BRANCH);
		github.dropBranch(REPO, RUN_BRANCH);
		expect(await resolver.current({ repo: REPO, path, ref: RUN_BRANCH })).toBeNull();
	});

	// The ref goes into a URL query string, so only what a branch name needs is allowed.
	it.each(["x&path=other.md", "a b", "../main", "-flag", "a?b", "x".repeat(300), ""])(
		"refuses the branch %j without calling GitHub",
		async (ref) => {
			github.requests.length = 0;
			await expect(resolver.current({ repo: REPO, path: nextPath(), ref })).rejects.toThrow(
				/not a valid branch/,
			);
			expect(github.requests).toEqual([]);
		},
	);
});

describe("GitHubArtefacts safety", () => {
	it("refuses a repository that is not configured, without calling GitHub", async () => {
		const before = github.requests.length;
		await expect(resolver.current({ repo: "other/repo", path: "a.md" })).rejects.toThrow(
			/not configured/,
		);
		expect(github.requests.length).toBe(before);
	});

	it("refuses paths that escape the repository", async () => {
		for (const path of ["../x.md", "a/../b.md", "/abs.md", "a//b.md", ""]) {
			await expect(resolver.current({ repo: REPO, path }), path).rejects.toThrow(/relative path/);
		}
	});

	it("refuses a file over the size limit", async () => {
		const path = nextPath();
		const sha = github.commit(REPO, path, "x".repeat(MAX_ARTEFACT_BYTES + 1));
		await expect(resolver.read({ repo: REPO, path, commitSha: sha })).rejects.toThrow(
			/larger than/,
		);
	});

	it("sends the token only to the configured server, and never repeats it in an error", async () => {
		github.failWith(500);
		const error = await resolver.current({ repo: REPO, path: nextPath() }).catch((e) => e);
		github.failWith(null);
		expect(String(error.message)).toMatch(/500/);
		expect(String(error.message)).not.toContain(TOKEN);
		expect(new Set(github.authHeaders)).toEqual(new Set([`Bearer ${TOKEN}`]));

		const wrong = new GitHubArtefacts({
			token: "not-the-token-0000",
			allowedRepos: [REPO],
			baseUrl: github.url,
		});
		await expect(wrong.current({ repo: REPO, path: nextPath() })).rejects.toThrow(/401/);

		const unreachable = new GitHubArtefacts({
			token: TOKEN,
			allowedRepos: [REPO],
			baseUrl: "http://127.0.0.1:1",
		});
		const failure = await unreachable.current({ repo: REPO, path: "a.md" }).catch((e) => e);
		expect(String(failure.message)).toBe("GitHub could not be reached");
	});
});

/** A pending approval bound to the file as it is now; returns the approval and artefact ids. */
async function approvalFor(path: string, content: string, branch?: string) {
	const commitSha = github.commit(REPO, path, content, branch);
	const approval = await engine.approvals.create(
		{
			kind: "merge",
			risk: "medium",
			requestedAction: "Accept the opportunity",
			reason: "Assessment is ready",
			riskNotes: [],
			artefacts: [
				{
					type: "opportunity-assessment",
					repo: REPO,
					path,
					commitSha,
					contentHash: contentHashOf(Buffer.from(content)),
					ref: branch,
				},
			],
		},
		operator,
	);
	const { rows } = await owner.query<{ id: string }>(
		"select id from artefact where repo = $1 and path = $2 and commit_sha = $3",
		[REPO, path, commitSha],
	);
	return { approvalId: approval.id, artefactId: rows[0]?.id ?? "", commitSha };
}

describe("approvals with the real resolver", () => {
	it("decides normally while the file is unchanged", async () => {
		const { approvalId } = await approvalFor(nextPath(), "v1");
		const result = await engine.approvals.decide(
			approvalId,
			{ decision: "approved", reason: "ok" },
			operator,
		);
		expect(result.result).toBe("decided");
	});

	it("invalidates the approval when the file changes after the request", async () => {
		const path = nextPath();
		const { approvalId } = await approvalFor(path, "v1");
		const newSha = github.commit(REPO, path, "v2");
		const result = await engine.approvals.decide(
			approvalId,
			{ decision: "approved", reason: "ok" },
			operator,
		);
		if (result.result !== "invalidated") throw new Error(`expected invalidated: ${result.result}`);
		expect(result.replacement.artefacts).toMatchObject([
			{ commitSha: newSha, contentHash: contentHashOf(Buffer.from("v2")) },
		]);
	});

	it("refuses to decide when the file was deleted", async () => {
		const path = nextPath();
		const { approvalId } = await approvalFor(path, "v1");
		github.commit(REPO, path, null);
		await expect(
			engine.approvals.decide(approvalId, { decision: "approved", reason: "ok" }, operator),
		).rejects.toThrow(/no longer exists/);
	});
});

describe("approvals for a document on a run branch (#107)", () => {
	const decide = (id: string, decision: "approved" | "rejected") =>
		engine.approvals.decide(id, { decision, reason: "because" }, operator);

	it("can be approved while the pull request is unmerged", async () => {
		const { approvalId } = await approvalFor(nextPath(), "draft", RUN_BRANCH);
		expect((await decide(approvalId, "approved")).result).toBe("decided");
	});

	it("is invalidated when a commit lands on the run branch after the request", async () => {
		const path = nextPath();
		const { approvalId } = await approvalFor(path, "draft", RUN_BRANCH);
		const edit = github.commit(REPO, path, "edited in the pull request", RUN_BRANCH);
		const result = await decide(approvalId, "approved");
		if (result.result !== "invalidated") throw new Error(`expected invalidated: ${result.result}`);
		expect(result.replacement.artefacts).toMatchObject([{ commitSha: edit, ref: RUN_BRANCH }]);
	});

	it("can still be approved after the pull request is merged and its branch deleted", async () => {
		const path = nextPath();
		const { approvalId } = await approvalFor(path, "final", RUN_BRANCH);
		github.commit(REPO, path, "final");
		github.dropBranch(REPO, RUN_BRANCH);
		expect((await decide(approvalId, "approved")).result).toBe("decided");
	});

	it("can be rejected even when the document is on no branch any more", async () => {
		const path = nextPath();
		const { approvalId } = await approvalFor(path, "lost", RUN_BRANCH);
		github.dropBranch(REPO, RUN_BRANCH);
		expect((await decide(approvalId, "rejected")).result).toBe("decided");
	});

	it("cannot be approved when the document is on no branch any more", async () => {
		const path = nextPath();
		const { approvalId } = await approvalFor(path, "lost", RUN_BRANCH);
		github.dropBranch(REPO, RUN_BRANCH);
		await expect(decide(approvalId, "approved")).rejects.toThrow(/no longer exists/);
	});
});

describe("GET /artefacts/:id/content", () => {
	it("returns the file at the approved commit, not at head", async () => {
		const path = nextPath();
		const { artefactId, commitSha } = await approvalFor(path, "approved text");
		github.commit(REPO, path, "edited after approval");

		const res = await app.inject({
			method: "GET",
			url: `/artefacts/${artefactId}/content`,
			headers: asOperator,
		});
		expect(res.statusCode, res.body).toBe(200);
		const body = ArtefactContent.parse(res.json());
		expect(body).toMatchObject({ content: "approved text", commitSha, repo: REPO, path });
		expect(res.body).not.toContain(TOKEN);
	});

	it("answers 401, 403, 404 and 503 for the cases it cannot serve", async () => {
		const { artefactId } = await approvalFor(nextPath(), "text");
		const url = `/artefacts/${artefactId}/content`;
		expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
		const asWorker = { headers: { "x-test-actor": "worker" } };
		expect((await app.inject({ method: "GET", url, ...asWorker })).statusCode).toBe(403);
		const missing = "00000000-0000-4000-8000-000000000000";
		const none = await app.inject({
			method: "GET",
			url: `/artefacts/${missing}/content`,
			headers: asOperator,
		});
		expect(none.statusCode).toBe(404);
		const bare = await bareApp.inject({ method: "GET", url, headers: asOperator });
		expect(bare.statusCode).toBe(503);
	});

	it("answers 409 when the bytes at the commit do not match the recorded hash", async () => {
		const path = nextPath();
		const commitSha = github.commit(REPO, path, "real bytes");
		await engine.approvals.create(
			{
				kind: "merge",
				risk: "low",
				requestedAction: "x",
				reason: "x",
				riskNotes: [],
				artefacts: [
					{
						type: "t",
						repo: REPO,
						path,
						commitSha,
						contentHash: contentHashOf(Buffer.from("something else")),
					},
				],
			},
			operator,
		);
		const { rows } = await owner.query<{ id: string }>("select id from artefact where path = $1", [
			path,
		]);
		const res = await app.inject({
			method: "GET",
			url: `/artefacts/${rows[0]?.id}/content`,
			headers: asOperator,
		});
		expect(res.statusCode).toBe(409);
		expect(res.body).not.toContain(TOKEN);
	});

	it("keeps the token out of the logs when GitHub fails", async () => {
		const { artefactId } = await approvalFor(nextPath(), "text");
		const lines: string[] = [];
		const destination = new Writable({
			write(chunk, _enc, done) {
				lines.push(chunk.toString());
				done();
			},
		});
		// An empty redactor, so this proves nothing leaks even before masking.
		const logger = createLogger({ name: "test", redactor: new Redactor(), destination });
		const logged = buildApp({ engine, auth, artefacts: resolver }, logger);
		github.failWith(500);
		try {
			const res = await logged.inject({
				method: "GET",
				url: `/artefacts/${artefactId}/content`,
				headers: asOperator,
			});
			expect(res.statusCode).toBe(409);
		} finally {
			github.failWith(null);
			await logged.close();
		}
		expect(lines.join("")).not.toContain(TOKEN);
	});
});
