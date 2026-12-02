import { describe, expect, it } from "vitest";
import {
	assertSubscriptionEnvironment,
	buildSessionEnv,
	findBillingOverrides,
} from "./subscription-guard.ts";

describe("assertSubscriptionEnvironment", () => {
	it("accepts an environment without billing overrides", () => {
		expect(() =>
			assertSubscriptionEnvironment({ PATH: "/usr/bin", HOME: "/home/u" }),
		).not.toThrow();
	});

	it.each([
		"ANTHROPIC_API_KEY",
		"ANTHROPIC_AUTH_TOKEN",
		"ANTHROPIC_BASE_URL",
		"ANTHROPIC_FOUNDRY_RESOURCE",
		"CLAUDE_CODE_USE_FOUNDRY",
		"CLAUDE_CODE_USE_BEDROCK",
		"CLAUDE_CODE_USE_VERTEX",
	])("rejects %s", (name) => {
		expect(() => assertSubscriptionEnvironment({ [name]: "x" })).toThrow(name);
	});

	it("rejects a variable that is set but empty", () => {
		expect(() => assertSubscriptionEnvironment({ ANTHROPIC_API_KEY: "" })).toThrow(
			"ANTHROPIC_API_KEY",
		);
	});

	it("names every offending variable", () => {
		expect(findBillingOverrides({ CLAUDE_CODE_USE_FOUNDRY: "1", ANTHROPIC_API_KEY: "k" })).toEqual([
			"ANTHROPIC_API_KEY",
			"CLAUDE_CODE_USE_FOUNDRY",
		]);
	});
});

describe("buildSessionEnv", () => {
	it("passes through only allow-listed variables", () => {
		const env = buildSessionEnv({
			PATH: "/usr/bin",
			HOME: "/home/u",
			GITHUB_TOKEN: "secret",
			FACTORY_WORKER_TOKEN: "secret",
			ANTHROPIC_API_KEY: "secret",
		});
		expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/u" });
	});
});
