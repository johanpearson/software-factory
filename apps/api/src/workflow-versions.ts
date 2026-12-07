// A committed manifest, ai/workflows/versions.json, maps each `key@version` to the hash of its
// definition. The engine refuses changed content under a registered version, but only against a
// database that already holds the old one, so a fresh test database never notices. Comparing
// against the manifest catches an edit made without raising `version` (#115, #117) at test time.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashDefinition, parseDefinition } from "@factory/engine";
import { z } from "zod";
import { demoWorkflows } from "./demo-workflows.ts";
import { loadWorkflowFiles } from "./workflow-files.ts";

/** `key@version` to the definition's hash. Entries for retired versions stay. */
export type VersionManifest = Record<string, string>;

const Manifest = z.record(z.string().regex(/^[^@]+@\d+$/), z.string().regex(/^[0-9a-f]{64}$/));

// Code-point order, so the file reads the same whatever the machine's locale.
const byKey = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

export function manifestPath(aiDir: string): string {
	return join(aiDir, "workflows", "versions.json");
}

/** Reads the manifest. A missing file counts as empty, so the first lock can create it. */
export function readManifest(path: string): VersionManifest {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw err;
	}
	return Manifest.parse(JSON.parse(text));
}

export function writeManifest(path: string, manifest: VersionManifest): void {
	const sorted = Object.fromEntries(Object.entries(manifest).sort(byKey));
	writeFileSync(path, `${JSON.stringify(sorted, null, "\t")}\n`);
}

/**
 * Hashes every definition the factory can register: the YAML files and the seed:demo
 * definitions. Each goes through `parseDefinition` first, as `registerDefinition` does, so the
 * hash is the one the engine stores, and a change to a step a demo inherits shows up.
 */
export function currentWorkflowHashes(aiDir: string): VersionManifest {
	const defs = [...loadWorkflowFiles(aiDir), ...demoWorkflows.map((d) => parseDefinition(d))];
	const hashes: VersionManifest = {};
	for (const def of defs) {
		const id = `${def.key}@${def.version}`;
		const hash = hashDefinition(def);
		if (hashes[id] !== undefined && hashes[id] !== hash) {
			throw new Error(`${id} is defined twice with different content`);
		}
		hashes[id] = hash;
	}
	return hashes;
}

export interface VersionProblems {
	/** Listed versions whose definition no longer hashes to the recorded value. */
	changed: string[];
	/** Versions with no entry, each as the manifest line to add. */
	missing: string[];
}

export function compareWithManifest(
	manifest: VersionManifest,
	current: VersionManifest,
): VersionProblems {
	const changed: string[] = [];
	const missing: string[] = [];
	for (const [id, hash] of Object.entries(current).sort(byKey)) {
		const recorded = manifest[id];
		if (recorded === undefined) missing.push(`"${id}": "${hash}"`);
		else if (recorded !== hash) changed.push(id);
	}
	return { changed, missing };
}

export function describeProblems({ changed, missing }: VersionProblems): string {
	const lines: string[] = [];
	for (const id of changed) {
		lines.push(
			`${id} changed but kept its version. Raise \`version\` in that workflow; registered versions never change.`,
		);
	}
	if (missing.length > 0) {
		lines.push(
			"These workflow versions are not in ai/workflows/versions.json. Run `pnpm workflows:lock`, or add:",
			...missing.map((line) => `  ${line}`),
		);
	}
	return lines.join("\n");
}

/** Adds the missing entries. Never rewrites an existing one: a changed hash needs a new version. */
export function lockManifest(
	manifest: VersionManifest,
	current: VersionManifest,
): { manifest: VersionManifest; added: string[] } {
	const next = { ...manifest };
	const added: string[] = [];
	for (const [id, hash] of Object.entries(current)) {
		if (next[id] === undefined) {
			next[id] = hash;
			added.push(id);
		}
	}
	return { manifest: next, added: added.sort() };
}
