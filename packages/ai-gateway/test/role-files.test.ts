import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigFileError, loadAiConfig } from "../src/index.ts";

const MODELS = "profiles:\n  claude-code/subscription:\n    models: [haiku, sonnet, opus]\n";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "roles-"));
	mkdirSync(join(dir, "roles"));
	mkdirSync(join(dir, "prompts"));
	writeFileSync(join(dir, "models.yaml"), MODELS);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const role = (file: { name: string; yaml: string }) =>
	writeFileSync(join(dir, "roles", `${file.name}.yaml`), file.yaml);
const prompt = (name: string, text: string) => writeFileSync(join(dir, "prompts", name), text);
const expectRoleError = (yaml: string, message: RegExp) => {
	role({ name: "product_manager", yaml });
	expect(() => loadAiConfig(dir).roles).toThrow(message);
};
const good = "profile: author\nmodel: sonnet\nprompt: pm.md\n";

describe("loadRoles", () => {
	it("loads a role with its profile, model and prompt text", () => {
		role({ name: "product_manager", yaml: good });
		prompt("pm.md", "  You are a PM.\n");
		expect(loadAiConfig(dir).roles.setupFor("product_manager")).toEqual({
			profile: "author",
			model: "sonnet",
			prompt: "You are a PM.",
		});
	});

	it("returns undefined for an unknown role", () => {
		role({ name: "product_manager", yaml: good });
		prompt("pm.md", "x");
		expect(loadAiConfig(dir).roles.setupFor("mystery")).toBeUndefined();
	});

	it("names the file and field when the profile is unknown", () => {
		role({ name: "product_manager", yaml: "profile: root\nmodel: sonnet\nprompt: pm.md\n" });
		prompt("pm.md", "x");
		expect(() => loadAiConfig(dir).roles).toThrow(/product_manager\.yaml: profile:/);
	});

	it("rejects unknown keys so a typo cannot silently drop a setting", () => {
		role({ name: "product_manager", yaml: `${good}modle: opus\n` });
		prompt("pm.md", "x");
		expect(() => loadAiConfig(dir).roles).toThrow(ConfigFileError);
	});

	it("names the prompt file when it is missing or empty", () => {
		role({ name: "product_manager", yaml: good });
		expect(() => loadAiConfig(dir).roles).toThrow(/pm\.md: cannot read/);
		prompt("pm.md", "  \n");
		expect(() => loadAiConfig(dir).roles).toThrow(/pm\.md: the prompt is empty/);
	});

	it.each([
		[
			"a prompt reference that is a path",
			"profile: author\nmodel: sonnet\nprompt: ../secret.md\n",
			"prompt:",
		],
		["malformed YAML", "profile: [author\n", "invalid YAML"],
		[
			"a model not in ai/models.yaml",
			"profile: author\nmodel: gpt-5\nprompt: pm.md\n",
			'model: "gpt-5" is not in ai/models\\.yaml for claude-code/subscription \\(haiku, sonnet, opus\\)',
		],
	])("names the file for %s", (_what, yaml, problem) => {
		expectRoleError(yaml, new RegExp(`product_manager\\.yaml: ${problem}`));
	});

	it("accepts any model the registry lists, not only sonnet and opus", () => {
		role({ name: "product_manager", yaml: "profile: author\nmodel: haiku\nprompt: pm.md\n" });
		prompt("pm.md", "x");
		expect(loadAiConfig(dir).roles.setupFor("product_manager")?.model).toBe("haiku");
	});

	it("fails when there are no role files", () => {
		expect(() => loadAiConfig(dir).roles).toThrow(/no role files found/);
	});

	it("loads the real ai/ directory, with every role on a known profile", () => {
		const aiDir = fileURLToPath(new URL("../../../ai", import.meta.url));
		const roles = loadAiConfig(aiDir).roles;
		expect(roles.names).toContain("product_researcher");
		expect(roles.setupFor("security_engineer")).toMatchObject({ profile: "review", model: "opus" });
	});
});
