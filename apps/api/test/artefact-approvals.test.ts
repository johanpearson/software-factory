import { Writable } from "node:stream";
import { ArtefactContent } from "@factory/contracts";
import { type Actor, WorkflowEngine } from "@factory/engine";
import { createLogger, Redactor } from "@factory/secrets";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { AuthModule } from "../src/auth/index.ts";
import { contentHashOf, GitHubArtefacts } from "../src/github-artefacts.ts";
import { nextPath, REPO, RUN_BRANCH, GITHUB_TOKEN as TOKEN } from "./artefact-fixtures.ts";
import { type FakeGitHub, startFakeGitHub } from "./fake-github.ts";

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

/** A pending approval bound to the file as it is now; returns the approval and artefact ids. */
async function approvalFor(file: { path: string; content: string; branch?: string }) {
	const { path, content, branch } = file;
	const commitSha = github.commit({ repo: REPO, path, branch }, content);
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
		const { approvalId } = await approvalFor({ path: nextPath(), content: "v1" });
		const result = await engine.approvals.decide(
			approvalId,
			{ decision: "approved", reason: "ok" },
			operator,
		);
		expect(result.result).toBe("decided");
	});

	it("invalidates the approval when the file changes after the request", async () => {
		const path = nextPath();
		const { approvalId } = await approvalFor({ path, content: "v1" });
		const newSha = github.commit({ repo: REPO, path }, "v2");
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
		const { approvalId } = await approvalFor({ path, content: "v1" });
		github.commit({ repo: REPO, path }, null);
		await expect(
			engine.approvals.decide(approvalId, { decision: "approved", reason: "ok" }, operator),
		).rejects.toThrow(/no longer exists/);
	});
});

describe("approvals for a document on a run branch (#107)", () => {
	const decide = (id: string, decision: "approved" | "rejected") =>
		engine.approvals.decide(id, { decision, reason: "because" }, operator);

	/** An approval for a document on the run branch, after the branch is gone without a merge. */
	const approvalWithDroppedBranch = async () => {
		const { approvalId } = await approvalFor({
			path: nextPath(),
			content: "lost",
			branch: RUN_BRANCH,
		});
		github.dropBranch({ repo: REPO, branch: RUN_BRANCH });
		return approvalId;
	};

	it("can be approved while the pull request is unmerged", async () => {
		const { approvalId } = await approvalFor({
			path: nextPath(),
			content: "draft",
			branch: RUN_BRANCH,
		});
		expect((await decide(approvalId, "approved")).result).toBe("decided");
	});

	it("is invalidated when a commit lands on the run branch after the request", async () => {
		const path = nextPath();
		const { approvalId } = await approvalFor({ path, content: "draft", branch: RUN_BRANCH });
		const edit = github.commit(
			{ repo: REPO, path, branch: RUN_BRANCH },
			"edited in the pull request",
		);
		const result = await decide(approvalId, "approved");
		if (result.result !== "invalidated") throw new Error(`expected invalidated: ${result.result}`);
		expect(result.replacement.artefacts).toMatchObject([{ commitSha: edit, ref: RUN_BRANCH }]);
	});

	it("can still be approved after the pull request is merged and its branch deleted", async () => {
		const path = nextPath();
		const { approvalId } = await approvalFor({ path, content: "final", branch: RUN_BRANCH });
		github.commit({ repo: REPO, path }, "final");
		github.dropBranch({ repo: REPO, branch: RUN_BRANCH });
		expect((await decide(approvalId, "approved")).result).toBe("decided");
	});

	it("can be rejected even when the document is on no branch any more", async () => {
		const approvalId = await approvalWithDroppedBranch();
		expect((await decide(approvalId, "rejected")).result).toBe("decided");
	});

	it("cannot be approved when the document is on no branch any more", async () => {
		const approvalId = await approvalWithDroppedBranch();
		await expect(decide(approvalId, "approved")).rejects.toThrow(/no longer exists/);
	});
});

describe("GET /artefacts/:id/content", () => {
	it("returns the file at the approved commit, not at head", async () => {
		const path = nextPath();
		const { artefactId, commitSha } = await approvalFor({ path, content: "approved text" });
		github.commit({ repo: REPO, path }, "edited after approval");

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
		const { artefactId } = await approvalFor({ path: nextPath(), content: "text" });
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
		const commitSha = github.commit({ repo: REPO, path }, "real bytes");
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
		const { artefactId } = await approvalFor({ path: nextPath(), content: "text" });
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
