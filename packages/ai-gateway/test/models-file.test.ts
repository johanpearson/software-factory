import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadModels } from "../src/index.ts";

const SUBSCRIPTION = "claude-code/subscription";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "models-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const loadWith = (yaml: string) => {
	writeFileSync(join(dir, "models.yaml"), yaml);
	return loadModels(dir);
};

describe("loadModels", () => {
	it("loads the shipped ai/models.yaml with Haiku, Sonnet and Opus on the subscription", () => {
		const models = loadModels(fileURLToPath(new URL("../../../ai", import.meta.url)));
		expect(models.models(SUBSCRIPTION)).toEqual(["haiku", "sonnet", "opus"]);
		expect(models.allows({ runtimeProfile: SUBSCRIPTION, model: "opus" })).toBe(true);
		expect(models.allows({ runtimeProfile: SUBSCRIPTION, model: "gpt-5" })).toBe(false);
	});

	it.each([
		{
			what: "a profile ADR 0014 does not allow",
			yaml: "profiles:\n  openai/api:\n    models: [gpt-5]\n",
			problem: /models\.yaml: profiles: Unrecognized key: "openai\/api"/,
		},
		{
			what: "a profile with no models",
			yaml: `profiles:\n  ${SUBSCRIPTION}:\n    models: []\n`,
			problem: /models\.yaml: profiles\.claude-code\/subscription\.models/,
		},
		{
			what: "a model name with spaces",
			yaml: `profiles:\n  ${SUBSCRIPTION}:\n    models: [big model]\n`,
			problem: /models\.yaml: profiles\.claude-code\/subscription\.models\.0/,
		},
		{
			what: "an unknown key",
			yaml: "profiles: {}\nbudget: 10\n",
			problem: /models\.yaml: \(file\)/,
		},
		{ what: "malformed YAML", yaml: "profiles: [\n", problem: /models\.yaml: invalid YAML/ },
	])("names the file and field for $what", ({ yaml, problem }) => {
		expect(() => loadWith(yaml)).toThrow(problem);
	});

	it("names the file when it is missing", () => {
		expect(() => loadModels(dir)).toThrow(/models\.yaml: cannot read the file/);
	});
});
