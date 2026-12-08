import { describe, expect, it } from "vitest";
import { buildSessionEnv } from "./session-env.ts";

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
