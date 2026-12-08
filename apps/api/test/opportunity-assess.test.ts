// The shipped Stage 1 workflow, run through the real engine with a fake worker (issue #17):
// an idea is assessed, the worker reports the document, and the gate holds it for the operator.
import { AgentTaskStep, type ArtefactRef, type JobLease } from "@factory/contracts";
import { WorkflowEngine } from "@factory/engine";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { registerShippedWorkflows } from "./shipped-workflows.ts";

const operator = { type: "operator", id: "operator" } as const;

let engine: WorkflowEngine;

beforeAll(async () => {
	engine = new WorkflowEngine({
		connectionString: inject("appUrl"),
		pollingIntervalSeconds: 0.5,
		// Not decided in this test, so the resolver is never asked.
		artefactResolver: { current: async () => null },
	});
	await engine.start();
	await registerShippedWorkflows(engine, operator);
});
afterAll(() => engine?.stop());

// Other tests share the queue, so keep leasing until the job for this run turns up.
async function leaseRun(workerId: string, runId: string): Promise<JobLease> {
	for (let i = 0; i < 40; i++) {
		const job = await engine.workers.leaseJob(workerId);
		if (job?.runId === runId) return job;
		await new Promise((r) => setTimeout(r, 250));
	}
	throw new Error("the assessment job was never leased");
}

async function enrolAssessor() {
	const { code } = await engine.workers.createEnrolmentCode(operator);
	return engine.workers.enrol({
		code,
		name: "assess",
		capabilities: { runtimeProfiles: [], tools: [] },
	});
}

describe("opportunity.assess", () => {
	it("hands the worker the idea, then holds the reported assessment at the acceptance gate", async () => {
		const idea = await engine.ideas.create(
			{
				title: "Issue picker",
				description: "Pick my next issue.",
				tags: ["dev"],
				source: "manual",
			},
			operator,
		);
		const { runId } = await engine.ideas.startAssessment(idea.id, operator);

		const { workerId } = await enrolAssessor();
		const job = await leaseRun(workerId, runId);

		// The worker expands {ideaId} from this context.
		expect(job.runContext).toMatchObject({
			ideaId: idea.id,
			idea: { title: "Issue picker", description: "Pick my next issue." },
		});
		expect(AgentTaskStep.parse(job.step).role).toBe("product_researcher");

		const doc: ArtefactRef = {
			type: "opportunity_assessment",
			repo: "me/incubator",
			path: `ideas/${idea.id}/opportunity-assessment.md`,
			commitSha: "a".repeat(40),
			contentHash: "sha256:abc",
		};
		await engine.workers.finishJob(
			{ stepRunId: job.stepRunId, workerId },
			{
				status: "completed",
				outcome: "done",
				output: { result: "Pursue: a clear gap." },
				artefacts: [doc],
			},
		);

		const [gate] = await engine.approvals
			.list({ status: "pending" })
			.then((all) => all.filter((a) => a.runId === runId));
		expect(gate).toMatchObject({
			kind: "stage_gate",
			requestedAction: "Accept or reject this opportunity",
			agentMessage: "Pursue: a clear gap.",
			artefacts: [{ path: doc.path, commitSha: doc.commitSha }],
		});
	});
});
