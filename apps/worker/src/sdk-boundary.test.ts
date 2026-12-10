// CLAUDE.md: providers only behind the gateway interfaces. In the worker, only the subscription
// adapter may import the Agent SDK (#201). Tests may, to feed it recorded messages.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = import.meta.dirname;
const ADAPTER = join("runtime", "subscription");

function sourceFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return sourceFiles(path);
		return /\.ts$/.test(entry.name) && !/\.test\.ts$|-harness\.ts$/.test(entry.name) ? [path] : [];
	});
}

describe("the Agent SDK boundary", () => {
	it("is imported only by the subscription adapter", () => {
		const importers = sourceFiles(SRC)
			.filter((path) => readFileSync(path, "utf8").includes("@anthropic-ai/claude-agent-sdk"))
			.map((path) => relative(SRC, path));
		expect(importers.length).toBeGreaterThan(0);
		expect(importers.filter((path) => !path.startsWith(ADAPTER))).toEqual([]);
	});
});
