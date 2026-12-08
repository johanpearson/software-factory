import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecretResolver, envSource, Redactor } from "@factory/secrets";
import { describe, expect, it } from "vitest";
import { createGitPublisher } from "./publish-artefacts.ts";
import { runJob } from "./run-job.ts";
import { authorTools, harness, init, msg, result } from "./run-job-harness.ts";
import { lease } from "./run-job-lease.ts";

describe("runJob artefacts", () => {
	describe("artefact content checks (#17)", () => {
		const produces = [{ type: "opportunity_assessment", path: "assessment.md" }];
		const run = async (content: string) => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), content);
			const h = harness([init(authorTools), result()]);
			h.deps.prepareWorktree = async () => ({ path: dir, branch: "b" });
			let published = false;
			h.deps.publisher = {
				publish: async () => {
					published = true;
					return { artefacts: [], leftOut: [] };
				},
			};
			await runJob(lease({ produces }), h.deps);
			return { done: h.completed[0], published };
		};

		it("commits an assessment whose front matter is valid", async () => {
			const { done, published } = await run("---\nverdict: park\nscore: 40\n---\n# A\n");
			expect(done).toMatchObject({ status: "completed" });
			expect(published).toBe(true);
		});

		it("fails with a retry, and commits nothing, when the verdict is not one of the three", async () => {
			const { done, published } = await run("---\nverdict: maybe\nscore: 40\n---\n# A\n");
			expect(done).toMatchObject({ status: "failed", retryable: true });
			expect(JSON.stringify(done)).toMatch(/assessment\.md: front matter: verdict/);
			expect(published).toBe(false);
		});
	});

	describe("produces", () => {
		const produces = [{ type: "demo_brief", path: "assessment.md" }];
		const inDir = (h: ReturnType<typeof harness>, path: string) => {
			h.deps.prepareWorktree = async () => ({ path, branch: "b" });
		};

		it("fails with a retry when the session ends without writing the file", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			await runJob(lease({ produces }), h.deps);
			expect(h.completed).toEqual([
				{
					status: "failed",
					error: "the step ended without producing: demo_brief at assessment.md",
					retryable: true,
				},
			]);
			rmSync(dir, { recursive: true, force: true });
		});

		const ref = {
			type: "demo_brief",
			repo: "me/incubator",
			path: "assessment.md",
			commitSha: "a".repeat(40),
			contentHash: "sha256:x",
		};

		it("completes with the references the publisher returns", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			h.deps.publisher = { publish: async () => ({ artefacts: [ref], leftOut: [] }) };
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toMatchObject({
				status: "completed",
				outcome: "done",
				artefacts: [ref],
			});
			rmSync(dir, { recursive: true, force: true });
		});

		it("reports the pull request next to the agent's message, so the approval can show it (#87)", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			h.deps.publisher = {
				publish: async () => ({
					artefacts: [ref],
					leftOut: [],
					pullRequestUrl: "https://github.com/me/incubator/pull/4",
				}),
			};
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toMatchObject({
				status: "completed",
				output: { result: "all done", pullRequestUrl: "https://github.com/me/incubator/pull/4" },
			});
			rmSync(dir, { recursive: true, force: true });
		});

		it("still completes, without a link, when the pull request could not be opened", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			h.deps.publisher = {
				publish: async () => ({
					artefacts: [ref],
					leftOut: [],
					pullRequestError: "GitHub answered 403",
				}),
			};
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toEqual({
				status: "completed",
				outcome: "done",
				output: { result: "all done" },
				artefacts: [ref],
			});
			rmSync(dir, { recursive: true, force: true });
		});

		it("fails without a retry when the worker has no publisher", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toMatchObject({ status: "failed", retryable: false });
			rmSync(dir, { recursive: true, force: true });
		});

		it("fails with a retry when publishing fails, and the error holds no token", async () => {
			const dir = mkdtempSync(join(tmpdir(), "job-"));
			writeFileSync(join(dir, "assessment.md"), "# Assessment");
			const h = harness([init(authorTools), result()]);
			inDir(h, dir);
			h.deps.publisher = {
				publish: async () => {
					throw new Error("git push failed: could not resolve host");
				},
			};
			await runJob(lease({ produces }), h.deps);
			expect(h.completed[0]).toMatchObject({
				status: "failed",
				retryable: true,
				error: "could not publish the artefacts: git push failed: could not resolve host",
			});
			rmSync(dir, { recursive: true, force: true });
		});

		it("a role without Bash ends with a committed, pushed file", async () => {
			expect(authorTools).not.toContain("Bash");
			const root = mkdtempSync(join(tmpdir(), "job-e2e-"));
			const git = (cwd: string, ...a: string[]) =>
				execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
			const remote = join(root, "remote.git");
			const repo = join(root, "repo");
			mkdirSync(repo);
			git(root, "init", "-q", "--bare", "-b", "main", remote);
			git(repo, "init", "-q", "-b", "main");
			git(repo, "config", "user.email", "o@example.com");
			git(repo, "config", "user.name", "O");
			git(repo, "config", "commit.gpgsign", "false");
			writeFileSync(join(repo, "README.md"), "x\n");
			git(repo, "add", ".");
			git(repo, "commit", "-q", "-m", "init");

			const redactor = new Redactor();
			const token = await createSecretResolver({
				sources: [envSource({ FACTORY_WORKER_GITHUB_TOKEN: "ghp_e2e_token_0123456789" })],
				redactor,
			}).require("FACTORY_WORKER_GITHUB_TOKEN");
			const h = harness([init(authorTools), result()]);
			delete h.deps.prepareWorktree; // the real worktree, from the real repo
			h.deps.repoDir = repo;
			h.deps.workspacesRoot = join(root, "workspaces");
			h.deps.publisher = createGitPublisher({
				repo: "me/incubator",
				token,
				redact: (t) => redactor.redact(t),
				remoteUrl: () => remote,
			});
			// The session has only file tools: the "agent" writes the document and nothing else.
			h.deps.startSession = ({ options }) =>
				(async function* () {
					writeFileSync(join(options.cwd ?? "", "assessment.md"), "# Assessment\n");
					yield msg(init(authorTools));
					yield msg(result());
				})();

			await runJob(lease({ produces }), h.deps);

			const done = h.completed[0];
			if (done?.status !== "completed") throw new Error(JSON.stringify(done));
			const sha = git(remote, "rev-parse", "factory/run-22222222-2222-4222-8222-222222222222");
			expect(done.artefacts).toMatchObject([{ path: "assessment.md", commitSha: sha }]);
			expect(git(remote, "show", `${sha}:assessment.md`)).toBe("# Assessment");
			rmSync(root, { recursive: true, force: true });
		}, 30_000); // real git, many processes
	});
});
