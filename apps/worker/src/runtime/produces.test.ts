import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { missingArtefacts } from "./produces.ts";

const want = { type: "opportunity_assessment", path: "ideas/*/assessment.md" };
let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "produces-"));
	mkdirSync(join(dir, "ideas/a"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("missingArtefacts", () => {
	it("reports a declared artefact with no file", () => {
		expect(missingArtefacts(dir, [want])).toEqual([want]);
	});

	it("accepts a file that matches the glob", () => {
		writeFileSync(join(dir, "ideas/a/assessment.md"), "# Assessment");
		expect(missingArtefacts(dir, [want])).toEqual([]);
	});

	it("treats an empty file as missing", () => {
		writeFileSync(join(dir, "ideas/a/assessment.md"), "");
		expect(missingArtefacts(dir, [want])).toEqual([want]);
	});

	it("does not accept a symlink, which could point outside the worktree", () => {
		writeFileSync(join(tmpdir(), "outside-produces.md"), "secret");
		try {
			symlinkSync(join(tmpdir(), "outside-produces.md"), join(dir, "ideas/a/assessment.md"));
		} catch {
			return; // Windows without symlink rights; the WSL worker covers it.
		}
		expect(missingArtefacts(dir, [want])).toEqual([want]);
	});
});
