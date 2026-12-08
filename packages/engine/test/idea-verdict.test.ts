// When the operator decides the opportunity acceptance gate, the verdict and score in the approved
// assessment are copied to the idea in the same transaction (issue #81).
import { createHash } from "node:crypto";
import type { ArtefactRef, JobLease } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ArtefactVerificationError, WorkflowEngine } from "../src/index.ts";
import { uniqueKey } from "./draft-review.ts";
import { appRoleUrl, operator } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { currentStep } from "./step-queries.ts";
import { waitFor } from "./wait-for.ts";

const sha = (c: string) => c.repeat(40);
const hashOf = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const doc = (front: string) => `---\n${front}\n---\n\n# Assessment\n`;

// The "git" the engine reads: tests decide what a commit contains.
const files = new Map<string, string>();
// What the reader serves instead of the file, to play a source that disagrees with the record.
const served = new Map<string, string>();
// Paths whose read fails, as when the commit is no longer reachable.
const unreadable = new Set<string>();
const reads: string[] = [];
const resolver = {
	// Unchanged since the request, whatever the file says.
	current: async ({ path }: { repo: string; path: string }) => {
		const text = files.get(path);
		return text === undefined ? null : { commitSha: sha("a"), contentHash: hashOf(text) };
	},
};
const reader = {
	read: async ({ path, commitSha }: { repo: string; path: string; commitSha: string }) => {
		reads.push(`${path}@${commitSha}`);
		if (unreadable.has(path)) throw new Error("GitHub answered 404");
		const text = served.get(path) ?? files.get(path);
		return text === undefined ? null : Buffer.from(text);
	},
};

let engine: WorkflowEngine;
let bare: WorkflowEngine;
let db: pg.Client;
let workerId: string;
let n = 0;

beforeAll(async () => {
	engine = new WorkflowEngine({
		connectionString: appRoleUrl(),
		pollingIntervalSeconds: 0.5,
		artefactResolver: resolver,
		artefactReader: reader,
	});
	await engine.start();
	// Same resolver but no way to read content.
	bare = new WorkflowEngine({
		connectionString: appRoleUrl(),
		pollingIntervalSeconds: 0.5,
		artefactResolver: resolver,
	});
	await bare.start();
	db = await ownerClient();
	const { code } = await engine.workers.createEnrolmentCode(operator);
	workerId = (
		await engine.workers.enrol({
			code,
			name: "verdict",
			capabilities: { runtimeProfiles: [], tools: [] },
		})
	).workerId;
});

afterAll(async () => {
	await engine?.stop();
	await bare?.stop();
	await db?.end();
});

const definition = (spec: { key: string; type: string }) => ({
	key: spec.key,
	version: 1,
	start: "assess",
	steps: {
		assess: {
			type: "agent_task",
			role: "product_researcher",
			instructions: "Assess.",
			produces: [{ type: spec.type, path: "ideas/*/opportunity-assessment.md" }],
			retry: { max: 0, backoffSeconds: 1 },
			next: [{ to: "acceptance" }],
		},
		acceptance: {
			type: "approval",
			kind: "stage_gate",
			risk: "low",
			requestedAction: "Accept or reject",
			reason: "Gate",
			bind: "assess",
			next: [
				{ when: { outcome: "approved" }, to: "$succeed" },
				{ when: { outcome: "changes_requested" }, to: "assess" },
				{ when: { outcome: "rejected" }, to: "$reject" },
			],
		},
	},
});

/** An idea being assessed, with its run waiting at the gate on a document with this text. */
async function atGate(text: string, options: { type?: string } = {}) {
	const type = options.type ?? "opportunity_assessment";
	const path = `ideas/i${n++}/opportunity-assessment.md`;
	files.set(path, text);
	const idea = await engine.ideas.create(
		{ title: "Idea", description: "", tags: [], source: "manual" },
		operator,
	);
	const key = uniqueKey("verdict");
	await engine.runs.registerDefinition(definition({ key, type }), operator);
	const { runId } = await engine.runs.start(
		{ definitionKey: key, context: { ideaId: idea.id } },
		operator,
	);
	await db.query("update idea set status = 'assessing', assessment_run_id = $1 where id = $2", [
		runId,
		idea.id,
	]);
	const job = await waitFor(async () => {
		const leased: JobLease | null = await engine.workers.leaseJob(workerId);
		return leased?.runId === runId ? leased : undefined;
	});
	const ref: ArtefactRef = {
		type,
		repo: "me/incubator",
		path,
		commitSha: sha("a"),
		contentHash: hashOf(text),
	};
	await engine.workers.finishJob(
		{ stepRunId: job.stepRunId, workerId },
		{
			status: "completed",
			outcome: "done",
			artefacts: [ref],
		},
	);
	const step = await currentStep(db, runId);
	const { rows } = await db.query("select id from approval where step_run_id = $1", [step.id]);
	return { ideaId: idea.id, runId, approvalId: rows[0].id as string };
}

const ideaRow = async (gate: { ideaId: string }) =>
	(await db.query("select status, verdict, score from idea where id = $1", [gate.ideaId])).rows[0];
const decide = (
	gate: { approvalId: string },
	decision: "approved" | "rejected" | "changes_requested",
	e = engine,
) => e.approvals.decide(gate.approvalId, { decision, reason: "because" }, operator);

type Decision = "approved" | "rejected" | "changes_requested";

/** A gate on a document with this text, decided as given; returns the gate and the idea after. */
async function decidedGate(text: string, decision: Decision) {
	const g = await atGate(text);
	await decide(g, decision);
	return { g, idea: await ideaRow(g) };
}

describe("deciding the opportunity acceptance gate", () => {
	it.each([
		[
			"approving accepts the idea and copies verdict and score from the document",
			"approved",
			"verdict: pursue\nscore: 72",
			{ status: "accepted", verdict: "pursue", score: 72 },
		],
		[
			"rejecting rejects the idea and keeps the numbers the operator saw",
			"rejected",
			"verdict: drop\nscore: 12",
			{ status: "rejected", verdict: "drop", score: 12 },
		],
		[
			"requesting changes leaves the idea assessing",
			"changes_requested",
			"verdict: park\nscore: 40",
			{ status: "assessing", verdict: null, score: null },
		],
	] as [string, Decision, string, object][])("%s", async (_what, decision, front, expected) => {
		const { idea } = await decidedGate(doc(front), decision);
		expect(idea).toEqual(expected);
	});

	it("reads the document at the commit the approval is bound to, not at the head", async () => {
		await decidedGate(doc("verdict: pursue\nscore: 72"), "approved");
		expect(reads.at(-1)).toMatch(/opportunity-assessment\.md@a{40}$/);
	});

	it("audits the change with who decided and what was copied", async () => {
		const g = await atGate(doc("verdict: pursue\nscore: 80"));
		await decide(g, "approved");
		const { rows } = await db.query(
			"select actor_id, data from audit_event where action = 'idea.assessed' and subject_id = $1",
			[g.ideaId],
		);
		expect(rows).toEqual([
			{
				actor_id: "operator",
				data: { approvalId: g.approvalId, status: "accepted", verdict: "pursue", score: 80 },
			},
		]);
	});

	describe("approving against the verdict (#122)", () => {
		const decidedAudit = async (g: { approvalId: string }) =>
			(
				await db.query(
					"select data from audit_event where action = 'approval.decided' and subject_id = $1",
					[g.approvalId],
				)
			).rows[0].data;

		it.each(["drop", "park"])(
			"records the reason and the %s verdict it overrides",
			async (verdict) => {
				const g = await atGate(doc(`verdict: ${verdict}\nscore: 15`));
				await engine.approvals.decide(
					g.approvalId,
					{ decision: "approved", reason: "Strategic" },
					operator,
				);
				expect(await ideaRow(g)).toEqual({ status: "accepted", verdict, score: 15 });
				const { rows } = await db.query("select decision_reason from approval where id = $1", [
					g.approvalId,
				]);
				expect(rows[0].decision_reason).toBe("Strategic");
				expect(await decidedAudit(g)).toMatchObject({
					reason: "Strategic",
					againstVerdict: verdict,
				});
			},
		);

		it("does not flag a pursue verdict, or a rejection of a drop", async () => {
			const pursue = await atGate(doc("verdict: pursue\nscore: 80"));
			await decide(pursue, "approved");
			expect(await decidedAudit(pursue)).not.toHaveProperty("againstVerdict");
			const drop = await atGate(doc("verdict: drop\nscore: 10"));
			await decide(drop, "rejected");
			expect(await decidedAudit(drop)).not.toHaveProperty("againstVerdict");
		});
	});

	describe("when the document cannot be trusted", () => {
		it("refuses to approve a document without valid front matter, and decides nothing", async () => {
			const g = await atGate(doc("verdict: maybe\nscore: 50"));
			await expect(decide(g, "approved")).rejects.toThrow(ArtefactVerificationError);
			expect(await ideaRow(g)).toMatchObject({ status: "assessing" });
			expect((await engine.approvals.get(g.approvalId)).status).toBe("pending");
		});

		it("still lets the operator reject it, without numbers", async () => {
			const g = await atGate("# No front matter\n");
			await decide(g, "rejected");
			expect(await ideaRow(g)).toEqual({ status: "rejected", verdict: null, score: null });
		});

		// Saying no must not depend on being able to read the document (#107).
		it("still lets the operator reject when the document cannot be read, without numbers", async () => {
			const g = await atGate(doc("verdict: drop\nscore: 9"));
			unreadable.add([...files.keys()].at(-1) as string);
			await decide(g, "rejected");
			expect(await ideaRow(g)).toEqual({ status: "rejected", verdict: null, score: null });
		});

		it("still lets the operator reject when the bytes do not match the record, without numbers", async () => {
			const g = await atGate(doc("verdict: drop\nscore: 9"));
			served.set([...files.keys()].at(-1) as string, doc("verdict: pursue\nscore: 99"));
			await decide(g, "rejected");
			expect(await ideaRow(g)).toEqual({ status: "rejected", verdict: null, score: null });
		});

		it("refuses when the bytes at the commit are not the bytes that were bound", async () => {
			const g = await atGate(doc("verdict: pursue\nscore: 60"));
			// The resolver still says unchanged; only the bytes at the commit differ.
			served.set([...files.keys()].at(-1) as string, doc("verdict: pursue\nscore: 99"));
			await expect(decide(g, "approved")).rejects.toThrow(/hash/);
			expect(await ideaRow(g)).toMatchObject({ status: "assessing", score: null });
			expect((await engine.approvals.get(g.approvalId)).status).toBe("pending");
		});

		it("fails closed when the engine has no way to read content", async () => {
			const g = await atGate(doc("verdict: pursue\nscore: 60"));
			await expect(decide(g, "approved", bare)).rejects.toThrow(ArtefactVerificationError);
			expect((await engine.approvals.get(g.approvalId)).status).toBe("pending");
		});
	});

	it("leaves ideas alone for approvals of other kinds of artefact", async () => {
		const g = await atGate("# A brief\n", { type: "product_brief" });
		await decide(g, "approved");
		expect(await ideaRow(g)).toMatchObject({ status: "assessing", verdict: null });
	});
});
