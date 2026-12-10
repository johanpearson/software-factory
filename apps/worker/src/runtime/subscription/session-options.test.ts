import { describe, expect, it } from "vitest";
import { TOOL_PROFILES, ToolProfileName } from "../tool-profiles.ts";
import { buildSessionOptions } from "./session-options.ts";

const base = {
	declaredPaths: [] as string[],
	runId: "0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11",
	cwd: "/home/op/factory/workspaces/run-1",
	workerEnv: {
		PATH: "/usr/bin",
		HOME: "/home/op",
		FACTORY_WORKER_TOKEN: "fwt_secret",
		GITHUB_TOKEN: "ghp_secret",
	},
	otherPaths: ["/home/op/factory/workspaces/run-2", "/home/op/factory/workspaces/run-1"],
	model: "sonnet",
	rolePrompt: "You are a test role.",
	maxTurns: 20,
	canUseTool: async () => ({ behavior: "deny" as const, message: "no" }),
};

describe("buildSessionOptions", () => {
	it.each(ToolProfileName.options)("makes the sandbox mandatory for %s", (name) => {
		const options = buildSessionOptions({ ...base, profile: TOOL_PROFILES[name] });
		expect(options.sandbox).toMatchObject({
			enabled: true,
			failIfUnavailable: true,
			allowUnsandboxedCommands: false,
		});
		expect(options.settingSources).toEqual([]);
	});

	it.each(ToolProfileName.options)("passes an explicit tools list for %s", (name) => {
		const profile = TOOL_PROFILES[name];
		const options = buildSessionOptions({ ...base, profile });
		expect(options.tools).toEqual([...profile.tools]);
		// Pre-approved rules may only narrow tools that exist. An `Edit` rule governs every
		// file-writing tool, so it counts for a profile that lists only `Write`.
		const exists = (tool: string) =>
			profile.tools.includes(tool) || (tool === "Edit" && profile.tools.includes("Write"));
		for (const rule of options.allowedTools ?? []) {
			expect(exists(rule.split("(")[0] as string)).toBe(true);
		}
	});

	it.each(ToolProfileName.options)("loads no MCP servers or account connectors for %s", (name) => {
		const options = buildSessionOptions({ ...base, profile: TOOL_PROFILES[name] });
		expect(options.strictMcpConfig).toBe(true);
		expect(options.mcpServers).toBeUndefined();
		expect(options.settings).toMatchObject({ disableClaudeAiConnectors: true });
	});

	it("scopes network to the profile's domains", () => {
		const options = buildSessionOptions({ ...base, profile: TOOL_PROFILES.review });
		expect(options.sandbox?.network?.allowedDomains).toEqual([]);
		const dev = buildSessionOptions({ ...base, profile: TOOL_PROFILES.develop });
		expect(dev.sandbox?.network?.allowedDomains).toContain("registry.npmjs.org");
	});

	it("does not leak worker secrets into the session environment", () => {
		const options = buildSessionOptions({ ...base, profile: TOOL_PROFILES.develop });
		expect(options.env).toEqual({ PATH: "/usr/bin", HOME: "/home/op" });
	});

	it("denies other workspaces but never the session's own cwd", () => {
		const options = buildSessionOptions({ ...base, profile: TOOL_PROFILES.develop });
		const denied = options.sandbox?.filesystem?.denyRead ?? [];
		expect(denied).toContain("/home/op/factory/workspaces/run-2");
		expect(denied).not.toContain(base.cwd);
	});

	it("uses // for absolute paths in every pre-approved edit rule", () => {
		for (const name of ToolProfileName.options) {
			const rules = TOOL_PROFILES[name].allow({
				cwd: base.cwd,
				runId: base.runId,
				declaredPaths: ["ideas/x/a.md"],
			});
			for (const rule of rules.filter((r) => r.startsWith("Edit("))) {
				expect(rule).toMatch(/^Edit\(\/\/[^/]/);
			}
		}
	});

	it("needs HOME to build the deny list", () => {
		expect(() =>
			buildSessionOptions({
				...base,
				workerEnv: { PATH: "/usr/bin" },
				profile: TOOL_PROFILES.review,
			}),
		).toThrow(/HOME/);
	});
});
