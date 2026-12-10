// Test-only API entry for the Playwright smoke test (apps/web/e2e). It boots a throwaway Postgres,
// the real engine and the real operator login, then seeds one run waiting at an approval.
// The credentials below are public fixtures that protect nothing: the database dies with the process.
import { fileURLToPath } from "node:url";
import { APP_ROLE, createDb, enableAppRoleLogin, idea, product, runMigrations } from "@factory/db";
import { WorkflowEngine } from "@factory/engine";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { eq } from "drizzle-orm";
import { buildApp } from "../src/app.ts";
import { createOperatorAuth, hashPassword } from "../src/auth/index.ts";
import { contentHashOf } from "../src/github-artefacts.ts";
import { loadWorkflowFiles } from "../src/workflow-files.ts";

export const E2E_PASSWORD = "e2e fixture passphrase";
// Also written in apps/web/e2e/login.ts, which must not import API internals.
export const E2E_TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

const container = await new PostgreSqlContainer("postgres:17").start();
const ownerUrl = container.getConnectionUri();
await runMigrations(ownerUrl);
await enableAppRoleLogin(ownerUrl, "e2e-app-role-password");
const appUrl = new URL(ownerUrl);
appUrl.username = APP_ROLE;
appUrl.password = "e2e-app-role-password";

// An approval bound to a document, so the smoke test can check that the operator sees the text
// before deciding (#53). Its type makes the engine read the front matter when it is decided (#81). The text includes raw HTML, which must not reach the page as markup.
const ASSESSMENT = Buffer.from(
	"---\nverdict: pursue\nscore: 72\n---\n\n# E2E assessment\n\nThe case for it.\n\n<script>document.title = 'pwned'</script>\n",
);
const PULL_REQUEST_URL = "https://github.com/e2e/incubator/pull/1";
const assessment = {
	type: "opportunity_assessment",
	repo: "e2e/incubator",
	path: "ideas/e2e/opportunity-assessment.md",
	commitSha: "a".repeat(40),
	contentHash: contentHashOf(ASSESSMENT),
};

const engine = new WorkflowEngine({
	connectionString: appUrl.toString(),
	pollingIntervalSeconds: 0.5,
	// The seeded document never changes, so the resolver always reports the bound version.
	artefactReader: { read: async () => ASSESSMENT },
	artefactResolver: {
		current: async () => ({ commitSha: "a".repeat(40), contentHash: contentHashOf(ASSESSMENT) }),
	},
});
await engine.start();
const handle = createDb(appUrl.toString());

const operator = { type: "operator", id: "operator" } as const;
// The workflows the API ships, so "Start opportunity assessment" starts the real definition.
for (const definition of loadWorkflowFiles(
	fileURLToPath(new URL("../../../ai", import.meta.url)),
)) {
	await engine.runs.registerDefinition(definition, operator);
}
await engine.runs.registerDefinition(
	{
		key: "e2e.brief",
		version: 1,
		start: "review",
		steps: {
			review: {
				type: "approval",
				kind: "stage_gate",
				risk: "medium",
				requestedAction: "Approve the e2e brief",
				reason: "Seeded for the smoke test",
				next: [
					{ when: { outcome: "approved" }, to: "$succeed" },
					{ when: { outcome: "changes_requested" }, to: "review" },
					{ when: { outcome: "rejected" }, to: "$reject" },
				],
			},
		},
	},
	operator,
);
await engine.runs.start({ definitionKey: "e2e.brief" }, operator);
// Registered and never started, so the Workflows page has one to retire (#133).
await engine.runs.registerDefinition(
	{
		key: "e2e.unused",
		version: 1,
		start: "done",
		steps: {
			done: {
				type: "approval",
				kind: "stage_gate",
				risk: "low",
				requestedAction: "Nothing",
				reason: "Seeded for the smoke test",
				next: [
					{ when: { outcome: "approved" }, to: "$succeed" },
					{ when: { outcome: "changes_requested" }, to: "done" },
					{ when: { outcome: "rejected" }, to: "$reject" },
				],
			},
		},
	},
	operator,
);

// A run whose first attempt hit the usage limit, as a worker would report it (#50). The engine
// requeues it, so the run page shows a paused attempt and a queued one.
await engine.runs.registerDefinition(
	{
		key: "e2e.paused",
		version: 1,
		start: "draft",
		steps: {
			draft: {
				type: "agent_task",
				role: "product_manager",
				instructions: "Draft it.",
				next: [{ to: "$succeed" }],
			},
		},
	},
	operator,
);
const { runId: pausedRunId } = await engine.runs.start({ definitionKey: "e2e.paused" }, operator);
const { code: enrolmentCode } = await engine.workers.createEnrolmentCode(operator);
const { workerId } = await engine.workers.enrol({
	code: enrolmentCode,
	name: "e2e-worker",
	capabilities: { runtimeProfiles: [], tools: [] },
});
/** Plays a worker: leases jobs until the one for this run turns up, then reports its result. */
async function workAs(runId: string, result: Parameters<typeof engine.workers.finishJob>[1]) {
	for (;;) {
		const job = await engine.workers.leaseJob(workerId);
		if (job?.runId === runId) {
			await engine.workers.finishJob({ stepRunId: job.stepRunId, workerId }, result);
			return;
		}
		await new Promise((r) => setTimeout(r, 250));
	}
}

await workAs(pausedRunId, {
	status: "paused",
	reason: "Subscription usage limit reached",
	resumeAt: new Date(Date.now() + 3600_000).toISOString(),
});

// The Stage 1 shape: a step produces the assessment, the worker pushes it and opens a pull request,
// and the gate is bound to it. This is how the card gets the agent's message and the PR link.
await engine.runs.registerDefinition(
	{
		key: "e2e.assess",
		version: 1,
		start: "assess",
		steps: {
			assess: {
				type: "agent_task",
				role: "product_researcher",
				instructions: "Assess it.",
				produces: [{ type: assessment.type, path: assessment.path }],
				next: [{ to: "acceptance" }],
			},
			acceptance: {
				type: "approval",
				kind: "stage_gate",
				risk: "low",
				requestedAction: "Accept the e2e opportunity",
				reason: "Seeded for the smoke test",
				bind: "assess",
				next: [
					{ when: { outcome: "approved" }, to: "$succeed" },
					{ when: { outcome: "changes_requested" }, to: "assess" },
					{ when: { outcome: "rejected" }, to: "$reject" },
				],
			},
		},
	},
	operator,
);
const { runId: assessRunId } = await engine.runs.start({ definitionKey: "e2e.assess" }, operator);
await workAs(assessRunId, {
	status: "completed",
	outcome: "done",
	output: { result: "Pursue: the gap is real.", pullRequestUrl: PULL_REQUEST_URL },
	artefacts: [assessment],
});

// An accepted idea the smoke test promotes to a product. Accepting normally takes a worker and an
// approval, which the assessment test above does not finish, so the row is set directly.
const { id: acceptedIdeaId } = await engine.ideas.create(
	{ title: "Accepted e2e idea", description: "", tags: [], source: "manual" },
	operator,
);
// Its assessment is the run above, so the idea page links to that run's pull request (#178).
await handle.db
	.update(idea)
	.set({ status: "accepted", assessmentRunId: assessRunId })
	.where(eq(idea.id, acceptedIdeaId));

// A product whose definition the operator approved, so its page lists the document (#197). The gate
// is decided through the engine; the resolver reports the bound commit, so verification passes.
await engine.runs.registerDefinition(
	{
		key: "e2e.define",
		version: 1,
		start: "prd",
		steps: {
			prd: {
				type: "agent_task",
				role: "product_manager",
				instructions: "Write the PRD.",
				produces: [{ type: "prd", path: "products/e2e/prd.md" }],
				next: [{ to: "scope_gate" }],
			},
			scope_gate: {
				type: "approval",
				kind: "stage_gate",
				risk: "low",
				requestedAction: "Approve the e2e product scope",
				reason: "Seeded for the smoke test",
				bind: "prd",
				next: [
					{ when: { outcome: "approved" }, to: "$succeed" },
					{ when: { outcome: "changes_requested" }, to: "prd" },
					{ when: { outcome: "rejected" }, to: "$reject" },
				],
			},
		},
	},
	operator,
);
const { runId: defineRunId } = await engine.runs.start({ definitionKey: "e2e.define" }, operator);
await workAs(defineRunId, {
	status: "completed",
	outcome: "done",
	output: { result: "PRD written." },
	artefacts: [{ ...assessment, type: "prd", path: "products/e2e/prd.md" }],
});
const scopeGate = (await engine.approvals.list({ status: "pending" })).find(
	(a) => a.runId === defineRunId,
);
if (!scopeGate) throw new Error("the e2e.define run did not reach its gate");
await engine.approvals.decide(scopeGate.id, { decision: "approved", reason: "Seeded" }, operator);
const { id: definedIdeaId } = await engine.ideas.create(
	{ title: "Defined e2e idea", description: "", tags: [], source: "manual" },
	operator,
);
await handle.db.update(idea).set({ status: "accepted" }).where(eq(idea.id, definedIdeaId));
const definedProduct = await engine.products.promote(
	{ ideaId: definedIdeaId, input: { name: "Defined e2e product" }, repo: "e2e/incubator" },
	operator,
);
await handle.db
	.update(product)
	.set({ status: "defined", defineRunId })
	.where(eq(product.id, definedProduct.id));

const app = buildApp({
	engine,
	incubatorRepo: "e2e/incubator",
	artefacts: { read: async () => ASSESSMENT },
	auth: createOperatorAuth({
		handle,
		passwordHash: await hashPassword(E2E_PASSWORD),
		totpSecret: E2E_TOTP_SECRET,
	}),
});
app.addHook("onClose", async () => {
	await engine.stop();
	await handle.close();
	await container.stop();
});
await app.listen({ port: Number(process.env.E2E_API_PORT ?? 4000), host: "127.0.0.1" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => void app.close().finally(() => process.exit(0)));
}
