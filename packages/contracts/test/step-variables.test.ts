import { describe, expect, it } from "vitest";
import { AgentTaskStep, expandStep, StepVariableError, WorkflowDefinition } from "../src/index.ts";

const IDEA = "0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";

const step = (over: Record<string, unknown> = {}) =>
	AgentTaskStep.parse({
		type: "agent_task",
		role: "product_researcher",
		instructions: "Write ideas/{ideaId}/a.md for idea {ideaId}.",
		produces: [{ type: "assessment", path: "ideas/{ideaId}/a.md" }],
		next: [{ to: "$succeed" }],
		...over,
	});

describe("expandStep", () => {
	it("fills {ideaId} in the instructions and the produced paths from the run context", () => {
		const out = expandStep(step(), { ideaId: IDEA });
		expect(out.instructions).toBe(`Write ideas/${IDEA}/a.md for idea ${IDEA}.`);
		expect(out.produces[0]?.path).toBe(`ideas/${IDEA}/a.md`);
	});

	it("leaves a step without placeholders alone, whatever the context holds", () => {
		const plain = step({ instructions: "Do it.", produces: [] });
		expect(expandStep(plain, { anything: "x" })).toEqual(plain);
	});

	it("refuses a step that needs the idea when the context has none", () => {
		expect(() => expandStep(step(), {})).toThrow(StepVariableError);
	});

	// The value ends up in a path the worker globs and in an Edit permission rule.
	it.each(["../../etc", "a/b", "*", "", 42])("refuses %j as an idea id", (bad) => {
		expect(() => expandStep(step(), { ideaId: bad })).toThrow(StepVariableError);
	});
});

describe("a definition that uses step variables", () => {
	const def = (instructions: string, path: string) => ({
		key: "t.vars",
		version: 1,
		start: "a",
		steps: {
			a: {
				type: "agent_task",
				role: "product_researcher",
				instructions,
				produces: [{ type: "x", path }],
				next: [{ to: "$succeed" }],
			},
		},
	});

	it("accepts the known variable", () => {
		expect(WorkflowDefinition.safeParse(def("Idea {ideaId}", "ideas/{ideaId}/a.md")).success).toBe(
			true,
		);
	});

	it("rejects an unknown variable in the instructions or a path, naming it", () => {
		for (const bad of [def("Idea {ideaID}", "a.md"), def("Idea", "ideas/{id}/a.md")]) {
			const result = WorkflowDefinition.safeParse(bad);
			expect(result.success).toBe(false);
			expect(JSON.stringify(result.error?.issues)).toMatch(/unknown (step )?variable/);
		}
	});
});
