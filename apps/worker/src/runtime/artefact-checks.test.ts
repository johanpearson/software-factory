import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkArtefacts } from "./artefact-checks.ts";

const CRITERIA = "## Acceptance criteria\n- It works.\n";
const OK = `---\nid: US-0\ntitle: T\n---\n\n${CRITERIA}`;

let cwd: string;
beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "checks-"));
	mkdirSync(join(cwd, "stories"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

/** Writes each story under stories/ and returns what the worker would have found. */
function storiesOnDisk(stories: Record<string, string>) {
	return Object.entries(stories).map(([name, text]) => {
		writeFileSync(join(cwd, "stories", name), text);
		return { type: "product_story", path: `stories/${name}` };
	});
}

describe("checking product stories before they are committed (#126)", () => {
	it("passes a story with an id, a title and acceptance criteria", () => {
		expect(checkArtefacts(cwd, storiesOnDisk({ "ok.md": OK }))).toEqual([]);
	});

	it.each([
		["id", `---\ntitle: T\n---\n\n${CRITERIA}`],
		["title", `---\nid: US-1\n---\n\n${CRITERIA}`],
		["acceptance criteria", "---\nid: US-1\ntitle: T\n---\n\n## Story\nAs a dev.\n"],
	])("names the story that lacks %s", (missing, text) => {
		const found = storiesOnDisk({ "ok.md": OK, "bad.md": text });
		const problems = checkArtefacts(cwd, found);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toMatch(new RegExp(`^stories/bad\\.md: .*${missing}`));
	});

	it("does not check types it has no rule for", () => {
		writeFileSync(join(cwd, "prd.md"), "no front matter");
		expect(checkArtefacts(cwd, [{ type: "product_prd", path: "prd.md" }])).toEqual([]);
	});
});
