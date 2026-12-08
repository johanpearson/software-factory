// The engine refuses changed content under a registered version, but only against a database
// that already holds the old one, so a fresh test database never notices. Comparing against the
// committed manifest (workflow-manifest.ts) catches an edit made without raising `version`
// (#115, #117) at test time.
import { hashDefinition, parseDefinition } from "@factory/engine";
import { demoWorkflows } from "./demo-workflows.ts";
import { loadWorkflowFiles } from "./workflow-files.ts";
import { byKey, manifestPath, readManifest, type VersionManifest } from "./workflow-manifest.ts";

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

/** What is wrong with the manifest under `aiDir`, in words; empty when it matches the code. */
export function manifestProblems(aiDir: string): string {
	const manifest = readManifest(manifestPath(aiDir));
	return describeProblems(compareWithManifest(manifest, currentWorkflowHashes(aiDir)));
}
