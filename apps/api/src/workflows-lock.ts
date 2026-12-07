// `pnpm workflows:lock`: adds missing `key@version` entries to ai/workflows/versions.json.
// It never rewrites an entry, so it cannot hide an edit made without raising `version`.
import { fileURLToPath } from "node:url";
import {
	compareWithManifest,
	currentWorkflowHashes,
	describeProblems,
	lockManifest,
	manifestPath,
	readManifest,
	writeManifest,
} from "./workflow-versions.ts";

const aiDir = fileURLToPath(new URL("../../../ai", import.meta.url));
const path = manifestPath(aiDir);
const current = currentWorkflowHashes(aiDir);
const { manifest, added } = lockManifest(readManifest(path), current);
if (added.length > 0) writeManifest(path, manifest);
console.log(added.length > 0 ? `Added ${added.join(", ")}` : "Nothing to add.");

const { changed } = compareWithManifest(manifest, current);
if (changed.length > 0) {
	console.error(describeProblems({ changed, missing: [] }));
	process.exitCode = 1;
}
