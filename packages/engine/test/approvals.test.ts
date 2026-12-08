import { randomUUID } from "node:crypto";
import type { CreateApprovalRequest } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	type ArtefactResolver,
	ArtefactVerificationError,
	ForbiddenError,
	WorkflowEngine,
} from "../src/index.ts";
import { draftReviewDefinition, uniqueKey } from "./draft-review.ts";
import { eventTypes } from "./event-types.ts";
import { appRoleUrl, operator, worker } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { runRow } from "./run-row.ts";
import { currentStep } from "./step-queries.ts";

/** A file version: a full commit SHA and the content hash recorded for it. */
const version = (c: string) => ({ commitSha: c.repeat(40), contentHash: `sha256:${c}` });

// The "git" the resolver reads: tests change a file by editing this map.
const files = new Map<string, { commitSha: string; contentHash: string }>();
const resolver: ArtefactResolver = {
	current: async ({ repo, path }) => files.get(`${repo}:${path}`) ?? null,
};

let engine: WorkflowEngine;
let bare: WorkflowEngine; // no resolver configured
let db: pg.Client;

beforeAll(async () => {
	const make = async (artefactResolver?: ArtefactResolver) => {
		const e = new WorkflowEngine({
			connectionString: appRoleUrl(),
			pollingIntervalSeconds: 0.5,
			artefactResolver,
		});
		await e.start();
		return e;
	};
	engine = await make(resolver);
	bare = await make();
	db = await ownerClient();
});

afterAll(async () => {
	await engine?.stop();
	await bare?.stop();
	await db?.end();
});

/** A run waiting at its approval step; returns the pending approval's id. */
async function runAtApproval() {
	const key = uniqueKey("appr");
	await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
	const { runId } = await engine.runs.start({ definitionKey: key }, operator);
	await engine.runs.completeStep((await currentStep(db, runId)).id, { outcome: "done" }, worker);
	const [pending] = await engine.approvals
		.list({ status: "pending" })
		.then((all) => all.filter((a) => a.runId === runId));
	if (!pending) throw new Error("no pending approval");
	return { runId, approvalId: pending.id };
}

function request(repoFile: string, c = "a"): CreateApprovalRequest {
	files.set(`repo:${repoFile}`, version(c));
	return {
		kind: "merge",
		risk: "medium",
		requestedAction: "Merge the brief",
		reason: "Ready",
		riskNotes: [],
		artefacts: [{ type: "brief", repo: "repo", path: repoFile, ...version(c) }],
	};
}

const auditRows = async (approval: { id: string }) =>
	(
		await db.query<{ action: string; actor_type: string; actor_id: string }>(
			"select action, actor_type, actor_id from audit_event where subject_type = 'approval' and subject_id = $1 order by id",
			[approval.id],
		)
	).rows;

describe("deciding an approval", () => {
	it("records the decision, audits it and resumes the run in one go", async () => {
		const { runId, approvalId } = await runAtApproval();
		const result = await engine.approvals.decide(
			approvalId,
			{ decision: "approved", reason: "Looks right" },
			operator,
		);
		expect(result).toMatchObject({
			result: "decided",
			approval: { status: "approved", decisionReason: "Looks right", approver: "operator" },
		});
		expect(await runRow(db, runId)).toMatchObject({ status: "succeeded" });
		expect(await eventTypes(db, runId)).toContain("approval.decided");
		expect(await auditRows({ id: approvalId })).toEqual([
			{ action: "approval.decided", actor_type: "operator", actor_id: "operator" },
		]);
	});

	it("routes changes_requested and rejected through the definition", async () => {
		const a = await runAtApproval();
		await engine.approvals.decide(
			a.approvalId,
			{ decision: "changes_requested", reason: "x" },
			operator,
		);
		expect(await currentStep(db, a.runId)).toMatchObject({ step_key: "draft", status: "queued" });

		const b = await runAtApproval();
		await engine.approvals.decide(b.approvalId, { decision: "rejected", reason: "no" }, operator);
		expect(await runRow(db, b.runId)).toMatchObject({ status: "rejected" });
	});

	it("decides only once", async () => {
		const { approvalId } = await runAtApproval();
		await engine.approvals.decide(approvalId, { decision: "approved", reason: "ok" }, operator);
		expect(
			await engine.approvals.decide(approvalId, { decision: "rejected", reason: "late" }, operator),
		).toEqual({ result: "not_decided", reason: "approval is approved" });
		expect((await engine.approvals.get(approvalId)).status).toBe("approved");
	});

	it("applies exactly one of two simultaneous decisions", async () => {
		const { runId, approvalId } = await runAtApproval();
		const results = await Promise.all(
			(["approved", "rejected"] as const).map((decision) =>
				engine.approvals.decide(approvalId, { decision, reason: "race" }, operator),
			),
		);
		expect(results.map((r) => r.result).sort()).toEqual(["decided", "not_decided"]);
		const final = (await engine.approvals.get(approvalId)).status;
		// The run followed the one decision that won, not both.
		expect(await runRow(db, runId)).toMatchObject({
			status: final === "approved" ? "succeeded" : "failed",
		});
	});

	it("cannot be decided after the run was cancelled", async () => {
		const { runId, approvalId } = await runAtApproval();
		await engine.runs.cancel(runId, "stop", operator);
		expect(
			await engine.approvals.decide(approvalId, { decision: "approved", reason: "ok" }, operator),
		).toEqual({ result: "not_decided", reason: "approval is cancelled" });
	});

	it("expires an approval whose time ran out", async () => {
		const created = await engine.approvals.create(
			{
				...request("expiring.md"),
				artefacts: [],
				expiresAt: new Date(Date.now() + 200).toISOString(),
			},
			operator,
		);
		await new Promise((r) => setTimeout(r, 400));
		expect(
			await engine.approvals.decide(created.id, { decision: "approved", reason: "ok" }, operator),
		).toEqual({ result: "not_decided", reason: "approval expired" });
		expect((await engine.approvals.get(created.id)).status).toBe("expired");
	});
});

describe("who may decide", () => {
	it.each([
		["worker", worker],
		["system", { type: "system", id: "engine" } as const],
	])("refuses a %s actor and changes nothing", async (_name, actor) => {
		const { runId, approvalId } = await runAtApproval();
		await expect(
			engine.approvals.decide(approvalId, { decision: "approved", reason: "sneaky" }, actor),
		).rejects.toThrow(ForbiddenError);
		expect((await engine.approvals.get(approvalId)).status).toBe("pending");
		expect(await runRow(db, runId)).toMatchObject({ status: "waiting_approval" });
	});

	it("does not let completeStep report an approval outcome", async () => {
		const { runId, approvalId } = await runAtApproval();
		const step = await currentStep(db, runId);
		for (const actor of [worker, operator]) {
			await expect(
				engine.runs.completeStep(step.id, { outcome: "approved" }, actor),
			).rejects.toThrow(ForbiddenError);
		}
		expect((await engine.approvals.get(approvalId)).status).toBe("pending");
		expect(await runRow(db, runId)).toMatchObject({ status: "waiting_approval" });
	});
});

describe("content binding", () => {
	it("decides normally when the artefacts are unchanged", async () => {
		const created = await engine.approvals.create(request("same.md"), operator);
		const result = await engine.approvals.decide(
			created.id,
			{ decision: "approved", reason: "ok" },
			operator,
		);
		expect(result.result).toBe("decided");
	});

	it("invalidates and re-requests when an artefact changed", async () => {
		const created = await engine.approvals.create(request("changed.md", "a"), operator);
		files.set("repo:changed.md", version("b"));

		const result = await engine.approvals.decide(
			created.id,
			{ decision: "approved", reason: "ok" },
			operator,
		);
		if (result.result !== "invalidated") throw new Error(`expected invalidated: ${result.result}`);
		expect(result.approval).toMatchObject({ id: created.id, status: "invalidated" });
		expect(result.replacement).toMatchObject({
			status: "pending",
			requestedAction: created.requestedAction,
			artefacts: [version("b")],
		});
		expect(await auditRows(created)).toMatchObject([
			{ action: "approval.requested" },
			{ action: "approval.invalidated" },
		]);

		// The replacement binds the new content, so it can now be approved.
		const again = await engine.approvals.decide(
			result.replacement.id,
			{ decision: "approved", reason: "re-read" },
			operator,
		);
		expect(again.result).toBe("decided");
	});

	it("keeps a run waiting while its approval is re-requested", async () => {
		const { runId, approvalId } = await runAtApproval();
		// Bind an artefact to the step's approval after the fact, as the engine will when
		// steps start producing artefacts.
		files.set("repo:gate.md", version("a"));
		await db.query(
			"insert into artefact (type, repo, path, commit_sha, content_hash) values ('brief','repo','gate.md',$1,$2)",
			[version("a").commitSha, version("a").contentHash],
		);
		await db.query(
			"insert into approval_artefact select $1, id from artefact where path = 'gate.md' and commit_sha = $2",
			[approvalId, version("a").commitSha],
		);
		files.set("repo:gate.md", version("c"));

		const result = await engine.approvals.decide(
			approvalId,
			{ decision: "approved", reason: "ok" },
			operator,
		);
		if (result.result !== "invalidated") throw new Error("expected invalidated");
		expect(await runRow(db, runId)).toMatchObject({ status: "waiting_approval" });
		expect(result.replacement.stepRunId).toBe((await currentStep(db, runId)).id);

		await engine.approvals.decide(
			result.replacement.id,
			{ decision: "approved", reason: "ok" },
			operator,
		);
		expect(await runRow(db, runId)).toMatchObject({ status: "succeeded" });
	});

	it("fails closed when the content cannot be checked", async () => {
		const created = await engine.approvals.create(request("unchecked.md"), operator);
		await expect(
			bare.approvals.decide(created.id, { decision: "approved", reason: "ok" }, operator),
		).rejects.toThrow(ArtefactVerificationError);
		files.delete("repo:unchecked.md");
		await expect(
			engine.approvals.decide(created.id, { decision: "approved", reason: "ok" }, operator),
		).rejects.toThrow(ArtefactVerificationError);
		expect((await engine.approvals.get(created.id)).status).toBe("pending");
	});
});

describe("creating and listing", () => {
	it("creates a pending approval with its artefact refs and an audit row", async () => {
		const created = await engine.approvals.create(request("new.md"), worker);
		expect(created).toMatchObject({
			status: "pending",
			kind: "merge",
			artefacts: [{ repo: "repo", path: "new.md" }],
		});
		expect(await auditRows(created)).toEqual([
			{ action: "approval.requested", actor_type: "worker", actor_id: "test-worker" },
		]);
	});

	it("filters the list by status", async () => {
		const created = await engine.approvals.create(
			{ ...request("list.md"), artefacts: [] },
			operator,
		);
		await engine.approvals.decide(created.id, { decision: "rejected", reason: "no" }, operator);
		const rejected = await engine.approvals.list({ status: "rejected" });
		expect(rejected.map((a) => a.id)).toContain(created.id);
		const pending = await engine.approvals.list({ status: "pending" });
		expect(pending.map((a) => a.id)).not.toContain(created.id);
	});

	it("reports an unknown approval", async () => {
		await expect(engine.approvals.get(randomUUID())).rejects.toThrow("no approval");
	});
});
