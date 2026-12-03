import { describe, expect, it } from "vitest";
import { buildReadDenyRules } from "./deny-rules.ts";

describe("buildReadDenyRules", () => {
	const rules = buildReadDenyRules({
		home: "/home/op",
		otherPaths: ["/home/op/factory/workspaces/other-run"],
	});

	it("starts every permission rule with // so it means an absolute path", () => {
		expect(rules.permissionDeny.length).toBeGreaterThan(0);
		for (const rule of rules.permissionDeny) expect(rule).toMatch(/^Read\(\/\/[^/]/);
	});

	it("derives both layers from the same paths", () => {
		const fromRules = new Set(
			rules.permissionDeny.map((r) => r.slice("Read(/".length).replace(/\/\*\*\)$|\)$/, "")),
		);
		expect(fromRules).toEqual(new Set(rules.sandboxDenyRead));
	});

	it("covers home secrets and other workspaces but not the whole .claude directory", () => {
		expect(rules.sandboxDenyRead).toContain("/home/op/.ssh");
		expect(rules.sandboxDenyRead).toContain("/home/op/.config/gh");
		expect(rules.sandboxDenyRead).toContain("/home/op/.claude/.credentials.json");
		expect(rules.sandboxDenyRead).toContain("/home/op/factory/workspaces/other-run");
		expect(rules.sandboxDenyRead).not.toContain("/home/op/.claude");
	});

	it("rejects relative paths instead of producing a rule that matches nothing", () => {
		expect(() => buildReadDenyRules({ home: "home/op", otherPaths: [] })).toThrow(/absolute/);
		expect(() => buildReadDenyRules({ home: "/home/op", otherPaths: ["x"] })).toThrow(/absolute/);
	});
});
