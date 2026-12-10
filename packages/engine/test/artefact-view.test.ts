// What the approval view shows the operator (#53), and artefacts that live on a run branch (#107).
import type { ArtefactRef } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { ArtefactVerificationError } from "../src/index.ts";
import { type Letter, lookups, ref, setFile, useBindingWorld } from "./binding-fixture.ts";
import { uniqueKey } from "./draft-review.ts";
import { operator } from "./helpers.ts";

const w = useBindingWorld();
type DocName = string;
const doc = (name: DocName, c: Letter) => ({ path: `ideas/${name}/assessment.md`, c });
const PR_URL = "https://github.com/me/incubator/pull/12";

/** Finishes the leased job with a result message and optional pull request URL. */
async function finishWithOutput(output: { result: string; pullRequestUrl?: string }) {
	const { runId, job } = await w.startRun("draft");
	await w.finish(job, [ref(doc("e", "e"))], { output });
	return runId;
}

describe("what the approval view shows the operator (#53)", () => {
	it("carries each bound artefact's id and the producing step's final message", async () => {
		const runId = await finishWithOutput({ result: "Wrote the assessment." });
		const { view } = await w.approvalOf(runId);
		const { rows } = await w.db.query("select id from artefact where run_id = $1", [runId]);
		expect(view.artefacts).toMatchObject([{ id: rows[0].id, path: "ideas/e/assessment.md" }]);
		expect(view.agentMessage).toBe("Wrote the assessment.");
	});

	it("carries the pull request the worker opened (#87)", async () => {
		const runId = await finishWithOutput({ result: "Done.", pullRequestUrl: PR_URL });
		expect((await w.approvalOf(runId)).view.pullRequestUrl).toBe(PR_URL);
	});

	// The card renders this as a link, so only a GitHub pull request URL may reach it.
	it.each([
		"javascript:alert(1)",
		"https://evil.example/me/incubator/pull/12",
		"https://github.com.evil.example/me/incubator/pull/12",
		"https://github.com/me/incubator/issues/12",
	])("ignores %s as a pull request URL", async (url) => {
		const runId = await finishWithOutput({ result: "Done.", pullRequestUrl: url });
		expect((await w.approvalOf(runId)).view.pullRequestUrl).toBeNull();
	});

	// product.define binds prd, personas and scope; the scope agent writes for the decision (#196).
	it("shows the last producer's message and pull request when a gate binds several", async () => {
		const key = uniqueKey("producers");
		const author = ({ path, next }: { path: string; next: string }) => ({
			type: "agent_task",
			role: "product_manager",
			instructions: "Write it.",
			produces: [{ type: "assessment", path }],
			next: [{ to: next }],
		});
		await w.engine.runs.registerDefinition(
			{
				key,
				version: 1,
				start: "prd",
				steps: {
					prd: author({ path: "ideas/*/prd.md", next: "scope" }),
					scope: author({ path: "ideas/*/scope.md", next: "review" }),
					review: {
						type: "approval",
						kind: "stage_gate",
						risk: "medium",
						requestedAction: "Approve the scope",
						reason: "Stage gate",
						bind: ["prd", "scope"],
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
		const { runId } = await w.engine.runs.start({ definitionKey: key }, operator);
		type Report = { path: string; result: string; pullRequestUrl: string };
		const produce = async ({ path, ...output }: Report) =>
			w.finish(await w.leaseFor(runId), [ref({ path, c: "f" })], { output });
		await produce({ path: "ideas/m/prd.md", result: "PRD written.", pullRequestUrl: `${PR_URL}0` });
		await produce({
			path: "ideas/m/scope.md",
			result: "Cut it to three stories.",
			pullRequestUrl: PR_URL,
		});

		const { view } = await w.approvalOf(runId);
		expect(view.artefacts).toHaveLength(2);
		expect(view).toMatchObject({
			agentMessage: "Cut it to three stories.",
			pullRequestUrl: PR_URL,
		});
	});

	it("has no agent message when nothing is bound", async () => {
		const created = await w.engine.approvals.create(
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
	const onBranch = (name: string): ArtefactRef => ({ ...ref(doc(name, "a")), ref: BRANCH });

	/** A run waiting at its approval, with the document reported on the run branch. */
	async function waitingOnBranch(name: string) {
		const { runId, job } = await w.startRun("draft");
		await w.finish(job, [onBranch(name)]);
		return { runId, ...(await w.approvalOf(runId)) };
	}

	it("records the branch and shows it on the bound artefact", async () => {
		const { runId, view } = await waitingOnBranch("br1");
		const { rows } = await w.db.query("select ref from artefact where run_id = $1", [runId]);
		expect(rows).toEqual([{ ref: BRANCH }]);
		expect(view.artefacts).toMatchObject([{ ref: BRANCH }]);
	});

	it("asks the resolver about that branch when approving", async () => {
		setFile(doc("br2", "a"));
		const { id } = await waitingOnBranch("br2");
		lookups.length = 0;
		await w.decide({ approvalId: id, decision: "approved" });
		expect(lookups).toEqual([
			{ repo: "me/incubator", path: "ideas/br2/assessment.md", ref: BRANCH },
		]);
	});

	it("still refuses to approve when the document cannot be found", async () => {
		const { id } = await waitingOnBranch("br3");
		await expect(w.decide({ approvalId: id, decision: "approved" })).rejects.toThrow(
			ArtefactVerificationError,
		);
		expect((await w.engine.approvals.get(id)).status).toBe("pending");
	});

	// Approving grants something, so it checks what is being approved. Saying no grants nothing,
	// and must not depend on GitHub being reachable or the file being where the check looks.
	it.each(["rejected", "changes_requested"] as const)(
		"lets the operator decide %s without asking the resolver",
		async (decision) => {
			const { id } = await waitingOnBranch(`br-${decision}`);
			lookups.length = 0;
			const result = await w.decide({ approvalId: id, decision, reason: "no" });
			expect(result.result).toBe("decided");
			expect(lookups).toEqual([]);
		},
	);
});
