import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONFIG_FILE, ConfigError, DEFAULT_CONFIG, loadConfig } from "../src/config.ts";
import { isScored, isTest } from "../src/source.ts";
import type { RepoPath, RepoRoot } from "../src/types.ts";

function repoWith(config?: string): RepoRoot {
	const root = mkdtempSync(join(tmpdir(), "ratchet-config-")) as RepoRoot;
	if (config !== undefined) writeFileSync(join(root, CONFIG_FILE), config);
	return root;
}

const load = (config?: string, env: Record<string, string> = {}) =>
	loadConfig({ root: repoWith(config), env });

const path = (value: string) => value as RepoPath;

describe("loadConfig", () => {
	it("uses this repo's settings when there is no config file", () => {
		expect(load()).toEqual(DEFAULT_CONFIG);
		expect(load("{}")).toEqual(DEFAULT_CONFIG);
	});

	it("keeps today's file rules as the defaults", () => {
		const rules = DEFAULT_CONFIG.files;
		expect(isScored(path("apps/api/src/server.ts"), rules)).toBe(true);
		expect(isScored(path("scripts/bootstrap.mjs"), rules)).toBe(true);
		expect(isScored(path("packages/db/src/types.d.ts"), rules)).toBe(false);
		expect(isTest(path("apps/web/e2e/smoke.spec.ts"), rules)).toBe(true);
		expect(isTest(path("packages/engine/src/engine.ts"), rules)).toBe(false);
	});

	it("takes roots, patterns, threshold and base from the file, and defaults the rest", () => {
		const config = load(
			JSON.stringify({ roots: ["src"], source: "\\.js$", test: "__tests__/", threshold: 8 }),
		);
		expect(config).toMatchObject({ roots: ["src"], threshold: 8, base: "origin/main" });
		expect(isScored(path("src/a.js"), config.files)).toBe(true);
		expect(isScored(path("src/a.ts"), config.files)).toBe(false);
		expect(isTest(path("src/__tests__/a.js"), config.files)).toBe(true);
		expect(load(JSON.stringify({ base: "origin/trunk" })).base).toBe("origin/trunk");
	});

	it("lets RATCHET_BASE win over the file's base", () => {
		const config = JSON.stringify({ base: "origin/trunk" });
		expect(load(config, { RATCHET_BASE: "v1.0" }).base).toBe("v1.0");
		expect(load(undefined, { RATCHET_BASE: "v1.0" }).base).toBe("v1.0");
	});

	it.each([
		["broken JSON", "{ roots: [", /not valid JSON/],
		["an unknown key", JSON.stringify({ root: ["src"] }), /root/],
		["a bad pattern", JSON.stringify({ source: "(" }), /not a valid regular expression/],
		["a threshold over 10", JSON.stringify({ threshold: 11 }), /threshold/],
		["no roots", JSON.stringify({ roots: [] }), /roots/],
	])("rejects %s with a ConfigError that says what is wrong", (_, config, message) => {
		expect(() => load(config)).toThrow(ConfigError);
		expect(() => load(config)).toThrow(message);
	});
});
