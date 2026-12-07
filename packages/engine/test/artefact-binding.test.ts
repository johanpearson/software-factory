// Artefacts a worker reports at completion, and the approval step that binds them (issue #43).
import type { ArtefactRef, JobLease } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ArtefactResolver, ArtefactVerificationError, WorkflowEngine } from "../src/index.ts";
import {
	appRoleUrl,
	currentStep,
	eventTypes,
	operator,
	ownerClient,
	runRow,
	uniqueKey,
	waitFor,
} from "./helpers.ts";

const sha = (c: string) => c.repeat(40);
const hash = (c: string) => `sha256:${c}`;

// The "git" the resolver reads: tests change a file by editing this map.
const files = new Map<string, { commitSha: string; contentHash: string }>();
// Every question the engine asked it, to check which branch it was told to watch.
const lookups: { repo: string; path: string; ref?: string }[] = [];
const resolver: ArtefactResolver = {
	current: async ({ repo, path, ref }) => {
		lookups.push({ repo, path, ref });
		return files.get(`${repo}:${path}`) ?? null;
	},
};

let engine: WorkflowEngine;
let db: pg.Client;
let workerId: string;

beforeAll(async () => {
	engine = new WorkflowEngine({
		connectionString: appRoleUrl(),
		pollingIntervalSeconds: 0.5,
		artefactResolver: resolver,
	});
	await engine.start();
	db = await ownerClient();
	const { code } = await engine.createEnrolmentCode(operator);
	workerId = (
		await engine.enrolWorker({
			code,
			name: "artefacts",
			capabilities: { runtimeProfiles: [], tools: [] },
		})
	).workerId;
});

afterAll(async () => {
	await engine?.stop();
	await db?.end();
});

const definition = (key: string, bind?: string) => ({
	key,
	version: 1,
	start: "draft",
	steps: {
		draft: {
			type: "agent_task",
			role: "product_manager",
			instructions: "Write the assessment.",
			produces: [{ type: "assessment", path: "ideas/*/assessment.md" }],
			retry: { max: 1, backoffSeconds: 1 },
			next: [{ to: "review" }],
		},
		review: {
			type: "approval",
			kind: "stage_gate",
			risk: "medium",
			requestedAction: "Approve the assessment",
			reason: "Stage gate",
			...(bind ? { bind } : {}),
			next: [
				{ when: { outcome: "approved" }, to: "$succeed" },
				{ when: { outcome: "changes_requested" }, to: "draft" },
				{ when: { outcome: "rejected" }, to: "$reject" },
			],
		},
	},
});

const ref = (path: string, c: string): ArtefactRef => ({
	type: "assessment",
	repo: "me/incubator",
	path,
	commitSha: sha(c),
	contentHash: hash(c),
});

async function startRun(bind?: string): Promise<{ runId: string; job: JobLease }> {
	const key = uniqueKey("bind");
	await engine.registerDefinition(definition(key, bind), operator);
	const { runId } = await engine.startRun({ definitionKey: key }, operator);
	const job = await waitFor(async () => {
		const leased = await engine.leaseJob(workerId);
		return leased?.runId === runId ? leased : undefined;
	});
	return { runId, job };
}

const finish = (job: JobLease, artefacts: ArtefactRef[]) =>
	engine.finishJob(job.stepRunId, workerId, { status: "completed", outcome: "done", artefacts });

async function approvalOf(runId: string) {
	const step = await currentStep(db, runId);
	const { rows } = await db.query("select id from approval where step_run_id = $1", [step.id]);
	const id = rows[0]?.id as string;
	return { id, view: await engine.getApproval(id) };
}

describe("artefacts reported at completion", () => {
	it("records them with the run and the step run", async () => {
		const { runId, job } = await startRun();
		await finish(job, [ref("ideas/a/assessment.md", "a")]);

		const { rows } = await db.query(
			"select run_id, step_run_id, type, repo, path, commit_sha, content_hash from artefact where run_id = $1",
			[runId],
		);
		expect(rows).toEqual([
			{
				run_id: runId,
				step_run_id: job.stepRunId,
				type: "assessment",
				repo: "me/incubator",
				path: "ideas/a/assessment.md",
				commit_sha: sha("a"),
				content_hash: hash("a"),
			},
		]);
		expect(await eventTypes(db, runId)).toContain("artefacts.recorded");
		expect((await engine.getRun(runId)).artefacts).toMatchObject([
			{ path: "ideas/a/assessment.md", commitSha: sha("a") },
		]);
	});

	it("fails the step, without a retry, when a declared type is missing", async () => {
		const { runId, job } = await startRun();
		await finish(job, []);
		expect(await runRow(db, runId)).toMatchObject({ status: "failed" });
		const { rows } = await db.query("select error from step_run where id = $1", [job.stepRunId]);
		expect(rows[0].error).toMatch(/no artefact reported for assessment/);
	});

	it("fails the step when the worker reports a type the step did not declare", async () => {
		const { runId, job } = await startRun();
		await finish(job, [ref("ideas/a/assessment.md", "a"), { ...ref("x.md", "b"), type: "other" }]);
		expect(await runRow(db, runId)).toMatchObject({ status: "failed" });
		const { rows } = await db.query("select count(*)::int as n from artefact where run_id = $1", [
			runId,
		]);
		expect(rows[0].n).toBe(0);
	});

	it("refuses the same commit with a different content hash", async () => {
		const first = await startRun();
		await finish(first.job, [ref("ideas/dup/assessment.md", "d")]);
		const second = await startRun();
		await expect(
			finish(second.job, [{ ...ref("ideas/dup/assessment.md", "d"), contentHash: hash("z") }]),
		).rejects.toThrow(/different content hash/);
	});
});

describe("an approval step with bind", () => {
	it("binds the exact commit and hash the step reported", async () => {
		const { runId, job } = await startRun("draft");
		await finish(job, [ref("ideas/a/assessment.md", "a")]);

		const { view } = await approvalOf(runId);
		expect(view).toMatchObject({
			status: "pending",
			artefacts: [
				{
					type: "assessment",
					repo: "me/incubator",
					path: "ideas/a/assessment.md",
					commitSha: sha("a"),
					contentHash: hash("a"),
				},
			],
		});
	});

	it("approves when the content is unchanged", async () => {
		const { runId, job } = await startRun("draft");
		files.set("me/incubator:ideas/ok/assessment.md", {
			commitSha: sha("a"),
			contentHash: hash("a"),
		});
		await finish(job, [ref("ideas/ok/assessment.md", "a")]);
		const { id } = await approvalOf(runId);

		const decided = await engine.decideApproval(
			id,
			{ decision: "approved", reason: "ok" },
			operator,
		);
		expect(decided.result).toBe("decided");
		expect(await runRow(db, runId)).toMatchObject({ status: "succeeded" });
	});

	it("invalidates the approval when the content changes after the request", async () => {
		const { runId, job } = await startRun("draft");
		files.set("me/incubator:ideas/chg/assessment.md", {
			commitSha: sha("a"),
			contentHash: hash("a"),
		});
		await finish(job, [ref("ideas/chg/assessment.md", "a")]);
		const { id } = await approvalOf(runId);
		files.set("me/incubator:ideas/chg/assessment.md", {
			commitSha: sha("c"),
			contentHash: hash("c"),
		});

		const result = await engine.decideApproval(
			id,
			{ decision: "approved", reason: "ok" },
			operator,
		);
		if (result.result !== "invalidated") throw new Error(`expected invalidated: ${result.result}`);
		expect(result.replacement).toMatchObject({
			status: "pending",
			artefacts: [{ commitSha: sha("c"), contentHash: hash("c") }],
		});
		expect(await runRow(db, runId)).toMatchObject({ status: "waiting_approval" });
	});

	it("binds the latest visit, not the one the operator sent back", async () => {
		const { runId, job } = await startRun("draft");
		await finish(job, [ref("ideas/loop/assessment.md", "a")]);
		const first = await approvalOf(runId);
		files.set("me/incubator:ideas/loop/assessment.md", {
			commitSha: sha("a"),
			contentHash: hash("a"),
		});
		await engine.decideApproval(
			first.id,
			{ decision: "changes_requested", reason: "tighten it" },
			operator,
		);

		const again = await waitFor(async () => {
			const leased = await engine.leaseJob(workerId);
			return leased?.runId === runId ? leased : undefined;
		});
		await finish(again, [ref("ideas/loop/assessment.md", "b")]);

		const second = await approvalOf(runId);
		expect(second.id).not.toBe(first.id);
		expect(second.view.artefacts).toMatchObject([{ commitSha: sha("b") }]);
	});

	it("binds a repeated commit on the second visit (the agent changed nothing)", async () => {
		const { runId, job } = await startRun("draft");
		await finish(job, [ref("ideas/same/assessment.md", "a")]);
		const first = await approvalOf(runId);
		files.set("me/incubator:ideas/same/assessment.md", {
			commitSha: sha("a"),
			contentHash: hash("a"),
		});
		await engine.decideApproval(
			first.id,
			{ decision: "changes_requested", reason: "again" },
			operator,
		);
		const again = await waitFor(async () => {
			const leased = await engine.leaseJob(workerId);
			return leased?.runId === runId ? leased : undefined;
		});
		await finish(again, [ref("ideas/same/assessment.md", "a")]);

		const second = await approvalOf(runId);
		expect(second.view.artefacts).toMatchObject([{ commitSha: sha("a") }]);
	});

	it("hands the operator's reason and the previous document to the next attempt (#109)", async () => {
		const { runId, job } = await startRun("draft");
		expect(job.runContext).not.toHaveProperty("revision");
		await finish(job, [ref("ideas/rev/assessment.md", "a")]);
		const first = await approvalOf(runId);
		files.set("me/incubator:ideas/rev/assessment.md", {
			commitSha: sha("a"),
			contentHash: hash("a"),
		});
		await engine.decideApproval(
			first.id,
			{ decision: "changes_requested", reason: "x".repeat(5000) },
			operator,
		);

		const again = await waitFor(async () => {
			const leased = await engine.leaseJob(workerId);
			return leased?.runId === runId ? leased : undefined;
		});
		const revision = again.runContext.revision as { reason: string; previousArtefacts: unknown[] };
		expect(revision.previousArtefacts).toEqual([
			{ type: "assessment", repo: "me/incubator", path: "ideas/rev/assessment.md" },
		]);
		// Bounded, and marked as cut so the agent knows it is not the whole reason.
		expect(revision.reason.length).toBeLessThan(2100);
		expect(revision.reason.endsWith("\u2026")).toBe(true);
	});

	it("does not carry the reason on to a step after the approval (#109)", async () => {
		const key = uniqueKey("revnext");
		const base = definition(key, "draft");
		await engine.registerDefinition(
			{
				...base,
				steps: {
					...base.steps,
					review: {
						...base.steps.review,
						next: [
							{ when: { outcome: "approved" }, to: "publish" },
							{ when: { outcome: "changes_requested" }, to: "draft" },
							{ when: { outcome: "rejected" }, to: "$reject" },
						],
					},
					publish: {
						type: "agent_task",
						role: "product_manager",
						instructions: "Publish it.",
						next: [{ to: "$succeed" }],
					},
				},
			},
			operator,
		);
		const { runId } = await engine.startRun({ definitionKey: key }, operator);
		const lease = async () =>
			waitFor(async () => {
				const leased = await engine.leaseJob(workerId);
				return leased?.runId === runId ? leased : undefined;
			});
		files.set("me/incubator:ideas/next/assessment.md", {
			commitSha: sha("a"),
			contentHash: hash("a"),
		});

		await finish(await lease(), [ref("ideas/next/assessment.md", "a")]);
		await engine.decideApproval(
			(await approvalOf(runId)).id,
			{ decision: "changes_requested", reason: "tighten it" },
			operator,
		);
		const again = await lease();
		expect(again.runContext).toHaveProperty("revision");
		await finish(again, [ref("ideas/next/assessment.md", "a")]);
		await engine.decideApproval(
			(await approvalOf(runId)).id,
			{ decision: "approved", reason: "ok" },
			operator,
		);

		const publish = await lease();
		expect(publish.stepKey).toBe("publish");
		expect(publish.runContext).not.toHaveProperty("revision");
	});

	it("leaves an approval without bind unbound, as before", async () => {
		const { runId, job } = await startRun();
		await finish(job, [ref("ideas/nb/assessment.md", "a")]);
		expect((await approvalOf(runId)).view.artefacts).toEqual([]);
	});
});

describe("definitions", () => {
	it("reject a bind that does not name an agent_task with produces", async () => {
		const key = uniqueKey("badbind");
		for (const bind of ["review", "nowhere"]) {
			await expect(engine.registerDefinition(definition(key, bind), operator)).rejects.toThrow(
				/must be an agent_task step that declares produces/,
			);
		}
	});
});

describe("what the approval view shows the operator (#53)", () => {
	it("carries each bound artefact's id and the producing step's final message", async () => {
		const { runId, job } = await startRun("draft");
		await engine.finishJob(job.stepRunId, workerId, {
			status: "completed",
			outcome: "done",
			output: { result: "Wrote the assessment." },
			artefacts: [ref("ideas/e/assessment.md", "e")],
		});
		const { view } = await approvalOf(runId);
		const { rows } = await db.query("select id from artefact where run_id = $1", [runId]);
		expect(view.artefacts).toMatchObject([{ id: rows[0].id, path: "ideas/e/assessment.md" }]);
		expect(view.agentMessage).toBe("Wrote the assessment.");
	});

	it("carries the pull request the worker opened (#87)", async () => {
		const { runId, job } = await startRun("draft");
		await engine.finishJob(job.stepRunId, workerId, {
			status: "completed",
			outcome: "done",
			output: { result: "Done.", pullRequestUrl: "https://github.com/me/incubator/pull/12" },
			artefacts: [ref("ideas/f/assessment.md", "f")],
		});
		expect((await approvalOf(runId)).view.pullRequestUrl).toBe(
			"https://github.com/me/incubator/pull/12",
		);
	});

	// The card renders this as a link, so only a GitHub pull request URL may reach it.
	it.each([
		"javascript:alert(1)",
		"https://evil.example/me/incubator/pull/12",
		"https://github.com.evil.example/me/incubator/pull/12",
		"https://github.com/me/incubator/issues/12",
	])("ignores %s as a pull request URL", async (url) => {
		const { runId, job } = await startRun("draft");
		await engine.finishJob(job.stepRunId, workerId, {
			status: "completed",
			outcome: "done",
			output: { result: "Done.", pullRequestUrl: url },
			artefacts: [ref("ideas/g/assessment.md", "e")],
		});
		expect((await approvalOf(runId)).view.pullRequestUrl).toBeNull();
	});

	it("has no agent message when nothing is bound", async () => {
		const created = await engine.createApproval(
			{
				kind: "stage_gate",
				risk: "low",
				requestedAction: "Plain approval",
				reason: "No artefacts",
				riskNotes: [],
				artefacts: [],
			},
			operator,
		);
		expect(created.agentMessage).toBeNull();
		expect(created.artefacts).toEqual([]);
	});
});

// The worker pushes to `factory/run-<id>` and opens a pull request. Until it is merged, the
// document is on that branch only, so the engine has to ask about that branch (#107).
describe("artefacts on a run branch", () => {
	const BRANCH = "factory/run-0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";
	const onBranch = (path: string, c: string): ArtefactRef => ({ ...ref(path, c), ref: BRANCH });

	it("records the branch and shows it on the bound artefact", async () => {
		const { runId, job } = await startRun("draft");
		await finish(job, [onBranch("ideas/br1/assessment.md", "a")]);
		const { rows } = await db.query("select ref from artefact where run_id = $1", [runId]);
		expect(rows).toEqual([{ ref: BRANCH }]);
		expect((await approvalOf(runId)).view.artefacts).toMatchObject([{ ref: BRANCH }]);
	});

	it("asks the resolver about that branch when approving", async () => {
		const { runId, job } = await startRun("draft");
		files.set("me/incubator:ideas/br2/assessment.md", {
			commitSha: sha("a"),
			contentHash: hash("a"),
		});
		await finish(job, [onBranch("ideas/br2/assessment.md", "a")]);
		const { id } = await approvalOf(runId);
		lookups.length = 0;
		await engine.decideApproval(id, { decision: "approved", reason: "ok" }, operator);
		expect(lookups).toEqual([
			{ repo: "me/incubator", path: "ideas/br2/assessment.md", ref: BRANCH },
		]);
	});

	it("still refuses to approve when the document cannot be found", async () => {
		const { runId, job } = await startRun("draft");
		await finish(job, [onBranch("ideas/br3/assessment.md", "a")]);
		const { id } = await approvalOf(runId);
		await expect(
			engine.decideApproval(id, { decision: "approved", reason: "ok" }, operator),
		).rejects.toThrow(ArtefactVerificationError);
		expect((await engine.getApproval(id)).status).toBe("pending");
	});

	// Approving grants something, so it checks what is being approved. Saying no grants nothing,
	// and must not depend on GitHub being reachable or the file being where the check looks.
	it.each(["rejected", "changes_requested"] as const)(
		"lets the operator decide %s without asking the resolver",
		async (decision) => {
			const { runId, job } = await startRun("draft");
			await finish(job, [onBranch(`ideas/br-${decision}/assessment.md`, "a")]);
			const { id } = await approvalOf(runId);
			lookups.length = 0;
			const result = await engine.decideApproval(id, { decision, reason: "no" }, operator);
			expect(result.result).toBe("decided");
			expect(lookups).toEqual([]);
		},
	);
});
