import { describe, expect, it } from "vitest";
import { parseDefinition } from "../src/index.ts";
import { parallelDefinition } from "./parallel-fixture.ts";

/** Steps as plain mutable data, so a test can break one field at a time. */
type Steps = Record<string, { [field: string]: unknown }> & {
	fan: { [field: string]: unknown };
	prd: { [field: string]: unknown };
	review: { [field: string]: unknown };
};

function issuesOf(mutate: (steps: Steps) => void) {
	const input = structuredClone(parallelDefinition("test.p")) as {
		steps: Steps;
	};
	mutate(input.steps);
	try {
		parseDefinition(input);
		return [];
	} catch (error) {
		return (error as { issues: { message: string }[] }).issues.map((i) => i.message);
	}
}

describe("parallel steps in a definition", () => {
	it("accepts a parallel step whose branches end in $join", () => {
		expect(parseDefinition(parallelDefinition("test.ok")).steps.fan).toMatchObject({
			type: "parallel",
			branches: ["prd", "personas"],
		});
	});

	it("needs two or more branches", () => {
		expect(
			issuesOf((s) => {
				s.fan.branches = ["prd"];
			}).length,
		).toBeGreaterThan(0);
	});

	it("only accepts agent_task branches", () => {
		expect(
			issuesOf((s) => {
				s.fan.branches = ["prd", "review"];
			}),
		).toContain('"review" must be an agent_task step');
	});

	it("requires a branch to transition only to $join", () => {
		expect(
			issuesOf((s) => {
				s.prd.next = [{ to: "review" }];
			}),
		).toContain('branch "prd" may only transition to $join');
	});

	it("rejects $join outside a branch", () => {
		expect(
			issuesOf((s) => {
				s.review.next = [{ to: "$join" }];
			}),
		).toContain("$join is only for the branches of a parallel step");
	});

	it("rejects a branch that two parallel steps claim, or that another step leads to", () => {
		expect(
			issuesOf((s) => {
				s.other = { type: "parallel", branches: ["prd", "personas"], next: [{ to: "$succeed" }] };
				s.review.next = [{ to: "other" }];
			}).some((m) => m.includes("already a branch")),
		).toBe(true);
		expect(
			issuesOf((s) => {
				s.review.next = [{ when: { outcome: "approved" }, to: "prd" }, { to: "$reject" }];
			}).some((m) => m.includes("is a branch")),
		).toBe(true);
	});

	it("rejects a branch as the start step", () => {
		const input = { ...parallelDefinition("test.s"), start: "prd" };
		expect(() => parseDefinition(input)).toThrow();
	});
});
