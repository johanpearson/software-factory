// The committed manifest, ai/workflows/versions.json: `key@version` to the hash of its
// definition. See workflow-versions.ts for what it is checked against.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/** `key@version` to the definition's hash. Entries for retired versions stay. */
export type VersionManifest = Record<string, string>;

const Manifest = z.record(z.string().regex(/^[^@]+@\d+$/), z.string().regex(/^[0-9a-f]{64}$/));

// Code-point order, so the file reads the same whatever the machine's locale.
export const byKey = ([a]: [string, unknown], [b]: [string, unknown]) =>
	a < b ? -1 : a > b ? 1 : 0;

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

/** Locks the manifest file under `aiDir`, writing it only when something was added. */
export function lockManifestFile(aiDir: string, current: VersionManifest) {
	const path = manifestPath(aiDir);
	const locked = lockManifest(readManifest(path), current);
	if (locked.added.length > 0) writeManifest(path, locked.manifest);
	return locked;
}
