import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadRoles, RoleFileError } from "./role-files.ts";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "roles-"));
	mkdirSync(join(dir, "roles"));
	mkdirSync(join(dir, "prompts"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const role = (name: string, yaml: string) =>
	writeFileSync(join(dir, "roles", `${name}.yaml`), yaml);
const prompt = (name: string, text: string) => writeFileSync(join(dir, "prompts", name), text);
const good = "profile: author\nmodel: sonnet\nprompt: pm.md\n";

describe("loadRoles", () => {
	it("loads a role with its profile, model and prompt text", () => {
		role("product_manager", good);
		prompt("pm.md", "  You are a PM.\n");
		expect(loadRoles(dir).setupFor("product_manager")).toEqual({
			profile: "author",
			model: "sonnet",
			prompt: "You are a PM.",
		});
	});

	it("returns undefined for an unknown role", () => {
		role("product_manager", good);
		prompt("pm.md", "x");
		expect(loadRoles(dir).setupFor("mystery")).toBeUndefined();
	});

	it("names the file and field when the profile is unknown", () => {
		role("product_manager", "profile: root\nmodel: sonnet\nprompt: pm.md\n");
		prompt("pm.md", "x");
		expect(() => loadRoles(dir)).toThrow(/product_manager\.yaml: profile:/);
	});

	it("rejects unknown keys so a typo cannot silently drop a setting", () => {
		role("product_manager", `${good}modle: opus\n`);
		prompt("pm.md", "x");
		expect(() => loadRoles(dir)).toThrow(RoleFileError);
	});

	it("rejects a prompt reference that is a path", () => {
		role("product_manager", "profile: author\nmodel: sonnet\nprompt: ../secret.md\n");
		expect(() => loadRoles(dir)).toThrow(/product_manager\.yaml: prompt:/);
	});

	it("names the prompt file when it is missing or empty", () => {
		role("product_manager", good);
		expect(() => loadRoles(dir)).toThrow(/pm\.md: cannot read/);
		prompt("pm.md", "  \n");
		expect(() => loadRoles(dir)).toThrow(/pm\.md: the prompt is empty/);
	});

	it("names the file when the YAML is malformed", () => {
		role("product_manager", "profile: [author\n");
		expect(() => loadRoles(dir)).toThrow(/product_manager\.yaml: invalid YAML/);
	});

	it("fails when there are no role files", () => {
		expect(() => loadRoles(dir)).toThrow(/no role files found/);
	});

	it("loads the real ai/ directory, with every role on a known profile", () => {
		const aiDir = fileURLToPath(new URL("../../../../ai", import.meta.url));
		const roles = loadRoles(aiDir);
		expect(roles.names).toContain("product_researcher");
		expect(roles.setupFor("security_engineer")).toMatchObject({ profile: "review", model: "opus" });
	});
});
