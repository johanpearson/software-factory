import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createModelRouter, loadAiConfig, RoleRegistry } from "../src/index.ts";

const router = createModelRouter({
	roles: new RoleRegistry(
		new Map([["product_manager", { profile: "author", model: "sonnet", prompt: "PM" }]]),
	),
});

describe("createModelRouter", () => {
	it.each([
		{ why: "the role's default model", target: { role: "product_manager" }, model: "sonnet" },
		{
			why: "the step's model over the role's",
			target: { role: "product_manager", model: "opus" },
			model: "opus",
		},
	])("routes to $why, on the subscription", ({ target, model }) => {
		expect(router.route(target)).toEqual({ runtimeProfile: "claude-code/subscription", model });
	});

	it("has no route for a role without a role file", () => {
		expect(router.route({ role: "mystery", model: "opus" })).toBeUndefined();
	});
});

describe("a role's model changed in YAML", () => {
	it("routes the next lookup to the new model once the files are loaded again", () => {
		const dir = mkdtempSync(join(tmpdir(), "route-"));
		mkdirSync(join(dir, "roles"));
		mkdirSync(join(dir, "prompts"));
		writeFileSync(
			join(dir, "models.yaml"),
			"profiles:\n  claude-code/subscription:\n    models: [sonnet, opus]\n",
		);
		writeFileSync(join(dir, "prompts", "pm.md"), "You are a PM.");
		const roleFile = (model: string) =>
			writeFileSync(
				join(dir, "roles", "product_manager.yaml"),
				`profile: author\nmodel: ${model}\nprompt: pm.md\n`,
			);
		const routedModel = () =>
			createModelRouter(loadAiConfig(dir)).route({ role: "product_manager" })?.model;
		try {
			roleFile("sonnet");
			expect(routedModel()).toBe("sonnet");
			roleFile("opus");
			expect(routedModel()).toBe("opus");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
