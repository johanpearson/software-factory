// `pnpm workflows:lock`: adds missing `key@version` entries to ai/workflows/versions.json.
// It never rewrites an entry, so it cannot hide an edit made without raising `version`.
import { fileURLToPath } from "node:url";
import { lockManifestFile } from "./workflow-manifest.ts";
import {
	compareWithManifest,
	currentWorkflowHashes,
	describeProblems,
} from "./workflow-versions.ts";

const aiDir = fileURLToPath(new URL("../../../ai", import.meta.url));
const current = currentWorkflowHashes(aiDir);
const { manifest, added } = lockManifestFile(aiDir, current);
console.log(added.length > 0 ? `Added ${added.join(", ")}` : "Nothing to add.");

const { changed } = compareWithManifest(manifest, current);
if (changed.length > 0) {
	console.error(describeProblems({ changed, missing: [] }));
	process.exitCode = 1;
}
