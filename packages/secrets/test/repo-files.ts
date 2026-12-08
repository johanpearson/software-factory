import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

function* walk(dir: string, wanted: (fileName: string) => boolean): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === "dist") continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) yield* walk(path, wanted);
		else if (wanted(entry.name)) yield path;
	}
}

/** The package directories under apps/ and packages/, except this package: it owns the secrets. */
function packagesOutsideSecrets(): string[] {
	return ["apps", "packages"].flatMap((group) =>
		readdirSync(join(repoRoot, group))
			.filter((pkg) => !(group === "packages" && pkg === "secrets"))
			.map((pkg) => join(repoRoot, group, pkg)),
	);
}

/** Every `.ts` file in the other packages that `wanted` accepts by file name. */
export function* filesOutsideSecrets(wanted: (fileName: string) => boolean): Generator<string> {
	for (const dir of packagesOutsideSecrets()) yield* walk(dir, wanted);
}
