// The shipped Stage 2 workflow, run through the real engine with a fake worker (issues #126, #128):
// a product is defined by PRD and personas branches and then a scope step, the operator decides
// one gate over every document, and the product's status follows the decision.
import {
	AgentTaskStep,
	type ArtefactRef,
	type DecideApprovalRequest,
	expandStep,
	type JobLease,
	type ProductView,
} from "@factory/contracts";
import { WorkflowEngine } from "@factory/engine";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { registerShippedWorkflows } from "./shipped-workflows.ts";

const operator = { type: "operator", id: "operator" } as const;

/** A document the fake worker commits: its path and the artefact type the step declares for it. */
interface Doc {
	path: string;
	type: "product_prd" | "product_personas" | "product_scope" | "product_story";
}

/** A started run; the object form keeps the run id from being passed around as a bare string. */
interface Started {
	runId: string;
}

// What the resolver says each path currently is; the fake worker records it as it commits.
const current = new Map<string, { commitSha: string; contentHash: string }>();

let engine: WorkflowEngine;
let owner: pg.Client;
let workerId: string;

beforeAll(async () => {
	engine = new WorkflowEngine({
		connectionString: inject("appUrl"),
		pollingIntervalSeconds: 0.5,
		artefactResolver: { current: async ({ path }) => current.get(path) ?? null },
	});
	await engine.start();
	owner = new pg.Client({ connectionString: inject("ownerUrl") });
	await owner.connect();
	await registerShippedWorkflows(engine, operator);
	const { code } = await engine.workers.createEnrolmentCode(operator);
	({ workerId } = await engine.workers.enrol({
		code,
		name: "define",
		capabilities: { runtimeProfiles: [], tools: [] },
	}));
});
afterAll(async () => {
	await engine?.stop();
	await owner?.end();
});

// Other tests share the queue, so keep leasing until the job for this run turns up.
async function lease(run: Started): Promise<JobLease> {
	for (let i = 0; i < 40; i++) {
		const job = await engine.workers.leaseJob(workerId);
		if (job?.runId === run.runId) return job;
		await new Promise((r) => setTimeout(r, 250));
	}
	throw new Error("the job was never leased");
}

/** An accepted idea promoted to a draft product. */
async function draftProduct(): Promise<ProductView> {
	const idea = await engine.ideas.create(
		{ title: "Issue picker", description: "Pick my next issue.", tags: ["dev"], source: "manual" },
		operator,
	);
	await owner.query("update idea set status = 'accepted' where id = $1", [idea.id]);
	return engine.products.promote(
		{ ideaId: idea.id, input: { name: "Picker" }, repo: "me/incubator" },
		operator,
	);
}

/** The documents the shipped workflow asks for, under the product's docs path. */
function docsOf(product: ProductView) {
	const base = `products/${product.id}/docs/product`;
	return {
		prd: { path: `${base}/prd.md`, type: "product_prd" },
		personas: { path: `${base}/personas.md`, type: "product_personas" },
		mvp: { path: `${base}/mvp.md`, type: "product_scope" },
		story: { path: `${base}/stories/us-001.md`, type: "product_story" },
	} satisfies Record<string, Doc>;
}

// Each step commits on top of the last, so each gets its own commit id.
let commits = 0;
const nextCommit = () => (++commits).toString(16).padStart(40, "0");

/** Plays the worker for one writing step: commits the files and reports them. */
async function writeStep(run: Started, files: Doc[]): Promise<{ commit: string; job: JobLease }> {
	const job = await lease(run);
	const step = expandStep(AgentTaskStep.parse(job.step), job.runContext);
	expect(step.produces.map((p) => p.type)).toEqual(
		expect.arrayContaining(files.map((f) => f.type)),
	);
	const commit = nextCommit();
	const artefacts: ArtefactRef[] = files.map((file) => {
		const contentHash = `sha256:${commit}`;
		current.set(file.path, { commitSha: commit, contentHash });
		return { ...file, repo: "me/incubator", commitSha: commit, contentHash };
	});
	await engine.workers.finishJob(
		{ stepRunId: job.stepRunId, workerId },
		{ status: "completed", outcome: "done", artefacts },
	);
	return { commit, job };
}

/** The run, taken through every writing step to the gate. */
async function atGate() {
	const product = await draftProduct();
	const run = await engine.products.define(product.id, operator);
	const docs = docsOf(product);
	await writeStep(run, [docs.prd]);
	await writeStep(run, [docs.personas]);
	const scope = await writeStep(run, [docs.mvp, docs.story]);
	const pending = await engine.approvals.list({ status: "pending" });
	const gate = pending.find((a) => a.runId === run.runId);
	if (!gate) throw new Error("no gate");
	return { product, run, gate, scope };
}

type Gate = Awaited<ReturnType<typeof atGate>>["gate"];
const decide = (gate: Gate, input: DecideApprovalRequest) =>
	engine.approvals.decide(gate.id, input, operator);

const statusOf = async (product: ProductView) =>
	(await owner.query("select status from product where id = $1", [product.id])).rows[0].status;

const auditCount = async (event: { action: string; product: ProductView }) =>
	(
		await owner.query("select 1 from audit_event where action = $1 and subject_id = $2", [
			event.action,
			event.product.id,
		])
	).rowCount;

describe("product.define", () => {
	it("starts a run for a draft product and moves it to defining", async () => {
		const product = await draftProduct();
		const run = await engine.products.define(product.id, operator);

		expect(await statusOf(product)).toBe("defining");
		expect((await engine.products.get(product.id)).defineRunId).toBe(run.runId);
		const job = await lease(run);
		expect(job.runContext).toMatchObject({
			productId: product.id,
			ideaId: product.ideaId,
			product: { name: "Picker" },
			idea: { title: "Issue picker" },
		});
		const step = expandStep(AgentTaskStep.parse(job.step), job.runContext);
		expect(step.role).toBe("product_manager");
		expect(step.produces.map((p) => p.path)).toEqual([docsOf(product).prd.path]);
		expect(await auditCount({ action: "product.define_started", product })).toBe(1);
	});

	it("refuses a product that is not a draft", async () => {
		const product = await draftProduct();
		await engine.products.define(product.id, operator);
		await expect(engine.products.define(product.id, operator)).rejects.toThrow(/only a draft/);
	});

	it("writes the personas as a ux_researcher branch beside the PRD", async () => {
		const product = await draftProduct();
		const run = await engine.products.define(product.id, operator);
		await writeStep(run, [docsOf(product).prd]);
		const job = await lease(run);
		const step = expandStep(AgentTaskStep.parse(job.step), job.runContext);
		expect(job.stepKey).toBe("personas");
		expect(step.role).toBe("ux_researcher");
		expect(step.produces.map((p) => p.path)).toEqual([docsOf(product).personas.path]);
	});

	it("binds the gate to the documents of every writing step", async () => {
		const { product, gate } = await atGate();
		const docs = docsOf(product);
		expect(gate.artefacts.map((a) => a.path).sort()).toEqual(
			[docs.mvp.path, docs.personas.path, docs.prd.path, docs.story.path].sort(),
		);
	});

	it("approving defines the product and merges the tip of the run branch", async () => {
		const { product, run, gate, scope } = await atGate();
		await decide(gate, { decision: "approved", reason: "Good" });

		expect(await statusOf(product)).toBe("defined");
		const merge = await lease(run);
		// The scope step committed last, on top of the PRD commit, so its commit is what merges.
		expect(merge.merge).toEqual({ approvedCommit: scope.commit });
		expect(await auditCount({ action: "product.defined", product })).toBe(1);
	});

	it("rejecting sends the product back to draft, so it can be defined again", async () => {
		const { product, gate } = await atGate();
		await decide(gate, { decision: "rejected", reason: "No" });
		expect(await statusOf(product)).toBe("draft");
		await expect(engine.products.define(product.id, operator)).resolves.toHaveProperty("runId");
	});

	it("asking for changes keeps the product defining and reruns both branches with the reason", async () => {
		const { product, run, gate } = await atGate();
		await decide(gate, { decision: "changes_requested", reason: "Cut the scope" });
		expect(await statusOf(product)).toBe("defining");
		const docs = docsOf(product);
		for (const doc of [docs.prd, docs.personas]) {
			const again = await writeStep(run, [doc]);
			expect(again.job.runContext).toMatchObject({ revision: { reason: "Cut the scope" } });
		}
		const scope = await lease(run);
		expect(scope.stepKey).toBe("scope");
		expect(scope.runContext).not.toHaveProperty("revision");
	});
});
