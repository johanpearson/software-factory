import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listDirs } from "./run-agent.ts";

describe("listDirs", () => {
	it("lists what is under the workspaces root", () => {
		const root = mkdtempSync(join(tmpdir(), "ws-"));
		mkdirSync(join(root, "run-a"));
		mkdirSync(join(root, "run-b"));
		expect(listDirs(root).map((p) => p.split(/[/]/).at(-1))).toEqual(["run-a", "run-b"]);
		rmSync(root, { recursive: true, force: true });
	});

	it("is empty before the first worktree makes the root", () => {
		expect(listDirs(join(tmpdir(), "no-such-workspaces-root"))).toEqual([]);
	});
});
