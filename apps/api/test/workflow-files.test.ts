import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentTaskStep } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { loadWorkflowFiles, WorkflowFileError } from "../src/workflow-files.ts";

const SHIPPED_AI_DIR = fileURLToPath(new URL("../../../ai", import.meta.url));

function aiDirWith(files: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), "ai-"));
	mkdirSync(join(dir, "workflows"));
	writeFileSync(
		join(dir, "models.yaml"),
		"profiles:\n  claude-code/subscription:\n    models: [haiku, sonnet, opus]\n",
	);
	for (const [name, text] of Object.entries(files))
		writeFileSync(join(dir, "workflows", name), text);
	return dir;
}

const minimal = (key: string) => `
key: ${key}
version: 1
start: a
steps:
  a:
    type: approval
    kind: stage_gate
    risk: low
    requestedAction: x
    reason: y
    next:
      - to: $succeed
`;

const agentStep = (key: string, model: string) => `
key: ${key}
version: 1
start: draft
steps:
  draft:
    type: agent_task
    role: product_manager
    model: ${model}
    instructions: Draft it.
    next:
      - to: $succeed
`;

describe("loadWorkflowFiles", () => {
	it("loads and validates each definition", () => {
		const defs = loadWorkflowFiles(aiDirWith({ "t.one.yaml": minimal("t.one") }));
		expect(defs.map((d) => d.key)).toEqual(["t.one"]);
	});

	it("names the file when a definition is invalid", () => {
		const dir = aiDirWith({ "t.bad.yaml": minimal("t.bad").replace("start: a", "start: nope") });
		expect(() => loadWorkflowFiles(dir)).toThrow(/t\.bad\.yaml.*unknown step "nope"/);
	});

	it.each([
		{ model: "opus", loads: true },
		{ model: "gpt-5", loads: false },
	])("checks a step's model override ($model) against ai/models.yaml", ({ model, loads }) => {
		const dir = aiDirWith({ "t.agent.yaml": agentStep("t.agent", model) });
		const load = () => loadWorkflowFiles(dir);
		if (loads) expect(load()[0]?.steps.draft).toMatchObject({ model });
		else
			expect(load).toThrow(
				/t\.agent\.yaml: steps\.draft\.model: "gpt-5" is not in ai\/models\.yaml for claude-code\/subscription/,
			);
	});

	it("refuses a key that does not match the file name", () => {
		expect(() => loadWorkflowFiles(aiDirWith({ "t.x.yaml": minimal("t.y") }))).toThrow(
			WorkflowFileError,
		);
	});
});

describe("the shipped workflows", () => {
	const defs = loadWorkflowFiles(SHIPPED_AI_DIR);
	const roles = readdirSync(join(SHIPPED_AI_DIR, "roles")).map((f) => f.replace(/\.yaml$/, ""));

	it("all parse", () => {
		expect(defs.map((d) => d.key)).toContain("opportunity.assess");
	});

	it("only name roles that have a role file", () => {
		for (const def of defs) {
			for (const step of Object.values(def.steps)) {
				if (step.type === "agent_task") expect(roles).toContain(step.role);
			}
		}
	});

	// Stage 1 depends on these: the engine starts the run by this key, #81 reads the artefact
	// type, and the worker checks the type's front matter.
	it("opportunity.assess produces the assessment under the idea's folder, bound to the gate", () => {
		const def = defs.find((d) => d.key === "opportunity.assess");
		const assess = AgentTaskStep.parse(def?.steps.assess);
		expect(assess.produces).toEqual([
			{ type: "opportunity_assessment", path: "ideas/{ideaId}/opportunity-assessment.md" },
		]);
		expect(def?.steps.acceptance).toMatchObject({
			type: "approval",
			kind: "stage_gate",
			bind: "assess",
		});
	});
});
