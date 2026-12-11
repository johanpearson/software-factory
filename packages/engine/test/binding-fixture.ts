// Shared setup for the artefact binding tests (issues #43, #53, #107): an engine whose resolver
// reads a map the test edits, a worker, and helpers to drive a run to its approval.
import type { ArtefactRef, JobLease } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll } from "vitest";
import { type ArtefactResolver, WorkflowEngine } from "../src/index.ts";
import { uniqueKey } from "./draft-review.ts";
import { appRoleUrl, operator } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { currentStep } from "./step-queries.ts";
import { waitFor } from "./wait-for.ts";

/** One letter that stands for a document's content; the fake commit and hash derive from it. */
export type Letter = string;
export type RunId = string;

export const sha = (c: Letter) => c.repeat(40);
export const hash = (c: Letter) => `sha256:${c}`;

/** A document as the tests write it: where it is, and the letter that stands for its content. */
export interface Doc {
	path: string;
	c: Letter;
}

/** The artefact a worker would report for a document. */
export const ref = (doc: Doc): ArtefactRef => ({
	type: "assessment",
	repo: "me/incubator",
	path: doc.path,
	commitSha: sha(doc.c),
	contentHash: hash(doc.c),
});

export const definition = (spec: { key: string; bind?: string }) => ({
	key: spec.key,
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
			...(spec.bind ? { bind: spec.bind } : {}),
			next: [
				{ when: { outcome: "approved" }, to: "$succeed" },
				{ when: { outcome: "changes_requested" }, to: "draft" },
				{ when: { outcome: "rejected" }, to: "$reject" },
			],
		},
	},
});

// The "git" the resolver reads: tests change a file by editing this map.
const files = new Map<string, { commitSha: string; contentHash: string }>();
/** Every question the engine asked the resolver, to check which branch it was told to watch. */
export const lookups: { repo: string; path: string; ref?: string }[] = [];
const resolver: ArtefactResolver = {
	current: async ({ repo, path, ref }) => {
		lookups.push({ repo, path, ref });
		return files.get(`${repo}:${path}`) ?? null;
	},
};

/** Makes the resolver report this document as the current content of its path. */
export const setFile = (doc: Doc) =>
	files.set(`me/incubator:${doc.path}`, { commitSha: sha(doc.c), contentHash: hash(doc.c) });

type StepKey = string;
export type Decision = "approved" | "changes_requested" | "rejected";

/** The engine, database and worker the tests share, filled in before the first test runs. */
export class BindingWorld {
	engine!: WorkflowEngine;
	db!: pg.Client;
	workerId!: string;

	leaseFor = (runId: RunId) =>
		waitFor(async () => {
			const leased = await this.engine.workers.leaseJob(this.workerId);
			return leased?.runId === runId ? leased : undefined;
		});

	decide = (target: { approvalId: string; decision: Decision; reason?: string }) =>
		this.engine.approvals.decide(
			target.approvalId,
			{ decision: target.decision, reason: target.reason ?? "ok" },
			operator,
		);

	async startRun(bind?: StepKey): Promise<{ runId: string; job: JobLease }> {
		const key = uniqueKey("bind");
		await this.engine.runs.registerDefinition(definition({ key, bind }), operator);
		const { runId } = await this.engine.runs.start({ definitionKey: key }, operator);
		return { runId, job: await this.leaseFor(runId) };
	}

	/** Completes a leased job with these artefacts and any extra fields in its result. */
	finish = (job: JobLease, artefacts: ArtefactRef[], extra: { output?: object } = {}) =>
		this.engine.workers.finishJob(
			{ stepRunId: job.stepRunId, workerId: this.workerId },
			{ status: "completed", outcome: "done", artefacts, ...extra },
		);

	async approvalOf(runId: RunId) {
		const step = await currentStep(this.db, runId);
		const { rows } = await this.db.query("select id from approval where step_run_id = $1", [
			step.id,
		]);
		const id = rows[0]?.id as string;
		return { id, view: await this.engine.approvals.get(id) };
	}
}

/** Registers the setup and teardown hooks of the calling test file and returns the world. */
export function useBindingWorld(): BindingWorld {
	const world = new BindingWorld();
	beforeAll(async () => {
		world.engine = new WorkflowEngine({
			connectionString: appRoleUrl(),
			pollingIntervalSeconds: 0.5,
			artefactResolver: resolver,
			artefactRepos: ["me/incubator"],
		});
		await world.engine.start();
		world.db = await ownerClient();
		const { code } = await world.engine.workers.createEnrolmentCode(operator);
		world.workerId = (
			await world.engine.workers.enrol({
				code,
				name: "artefacts",
				capabilities: { runtimeProfiles: [], tools: [] },
			})
		).workerId;
	});
	afterAll(async () => {
		await world.engine?.stop();
		await world.db?.end();
	});
	return world;
}
