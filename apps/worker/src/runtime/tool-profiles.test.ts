import { describe, expect, it } from "vitest";
import { TOOL_PROFILES } from "./tool-profiles.ts";

const ctx = {
	cwd: "/home/op/ws/run-1",
	runId: "run-1",
	declaredPaths: ["ideas/abc/opportunity-assessment.md"],
};

describe("document profiles pre-approve only the paths the step declares (#90)", () => {
	it.each(["author", "research"] as const)("%s may write a declared path", (name) => {
		expect(TOOL_PROFILES[name].allow(ctx)).toContain(
			"Edit(//home/op/ws/run-1/ideas/abc/opportunity-assessment.md)",
		);
	});

	it.each(["author", "research"] as const)("%s gets no broad write rule for ideas/", (name) => {
		const rules = TOOL_PROFILES[name].allow(ctx).filter((r) => r.startsWith("Edit("));
		expect(rules).toEqual(["Edit(//home/op/ws/run-1/ideas/abc/opportunity-assessment.md)"]);
	});

	it.each(["author", "research"] as const)("%s with nothing declared may write nothing", (name) => {
		const rules = TOOL_PROFILES[name].allow({ ...ctx, declaredPaths: [] });
		expect(rules.filter((r) => r.startsWith("Edit("))).toEqual([]);
	});
});

describe("the product docs path (#126)", () => {
	const docs = "products/6f1b7c0e-1111-4222-8333-444455556666/docs/product";
	const declaredPaths = [`${docs}/prd.md`, `${docs}/stories/*.md`];

	it("author may write exactly the product docs the step declares, and nothing else", () => {
		const rules = TOOL_PROFILES.author
			.allow({ ...ctx, declaredPaths })
			.filter((r) => r.startsWith("Edit("));
		expect(rules).toEqual([
			`Edit(//home/op/ws/run-1/${docs}/prd.md)`,
			`Edit(//home/op/ws/run-1/${docs}/stories/*.md)`,
		]);
	});
});
