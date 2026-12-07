import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	compareWithManifest,
	currentWorkflowHashes,
	describeProblems,
	lockManifest,
	manifestPath,
	readManifest,
	writeManifest,
} from "../src/workflow-versions.ts";
import { SHIPPED_AI_DIR } from "./shipped-workflows.ts";

describe("ai/workflows/versions.json", () => {
	it("records every shipped and demo workflow version at its current hash", () => {
		const problems = compareWithManifest(
			readManifest(manifestPath(SHIPPED_AI_DIR)),
			currentWorkflowHashes(SHIPPED_AI_DIR),
		);
		// An empty message means the manifest matches; otherwise it says what to do.
		expect(describeProblems(problems)).toBe("");
	});
});

const h = (c: string) => c.repeat(64);

describe("compareWithManifest", () => {
	it("names a version whose hash changed and tells you to raise it", () => {
		const problems = compareWithManifest({ "a@1": h("0") }, { "a@1": h("1") });
		expect(problems).toEqual({ changed: ["a@1"], missing: [] });
		expect(describeProblems(problems)).toMatch(/a@1 changed .*Raise `version`/);
	});

	it("prints the line to add for a version with no entry", () => {
		const problems = compareWithManifest({}, { "a@2": h("2") });
		expect(problems.missing).toEqual([`"a@2": "${h("2")}"`]);
		expect(describeProblems(problems)).toContain(`"a@2": "${h("2")}"`);
	});

	it("keeps entries for versions no longer defined", () => {
		expect(compareWithManifest({ "a@1": h("1"), "a@2": h("2") }, { "a@2": h("2") })).toEqual({
			changed: [],
			missing: [],
		});
	});
});

describe("lockManifest", () => {
	it("adds missing entries and never rewrites an existing one", () => {
		const { manifest, added } = lockManifest({ "a@1": h("0") }, { "a@1": h("1"), "b@1": h("2") });
		expect(manifest).toEqual({ "a@1": h("0"), "b@1": h("2") });
		expect(added).toEqual(["b@1"]);
	});

	it("round-trips through the file, sorted", () => {
		const path = join(mkdtempSync(join(tmpdir(), "versions-")), "versions.json");
		expect(readManifest(path)).toEqual({});
		writeManifest(path, { "b@1": h("b"), "a@1": h("a") });
		expect(readManifest(path)).toEqual({ "a@1": h("a"), "b@1": h("b") });
		expect(Object.keys(JSON.parse(readFileSync(path, "utf8")))).toEqual(["a@1", "b@1"]);
	});
});

describe("currentWorkflowHashes", () => {
	it("covers the YAML workflows and the seed:demo definitions", () => {
		const ids = Object.keys(currentWorkflowHashes(SHIPPED_AI_DIR));
		expect(ids).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^opportunity\.assess@\d+$/),
				expect.stringMatching(/^demo\.agent_task_slow@\d+$/),
			]),
		);
	});
});
