import { globSync, lstatSync } from "node:fs";
import { sep } from "node:path";
import type { ProducedArtefact } from "@factory/contracts";

/** A declared artefact matched to one real file, as a path relative to the worktree. */
export interface FoundArtefact {
	type: string;
	path: string;
}

/**
 * Every non-empty regular file the declared globs match. A symlink could point outside the
 * worktree, and an empty file is what an agent leaves behind when it stops early.
 */
export function foundArtefacts(
	cwd: string,
	produces: readonly ProducedArtefact[],
): FoundArtefact[] {
	return produces.flatMap(({ type, path }) =>
		globSync(path, { cwd })
			.sort()
			.filter((match) => {
				try {
					const stat = lstatSync(`${cwd}/${match}`);
					return stat.isFile() && stat.size > 0;
				} catch {
					return false;
				}
			})
			// Git and the artefact references use `/`; only a Windows dev machine globs with `\`.
			.map((match) => ({ type, path: sep === "\\" ? match.replaceAll("\\", "/") : match })),
	);
}

/**
 * Returns the declared artefacts that have no matching file in the worktree.
 * Committing what was found is `publish-artefacts.ts` (#51).
 */
export function missingArtefacts(
	cwd: string,
	produces: readonly ProducedArtefact[],
): ProducedArtefact[] {
	return produces.filter((declared) => foundArtefacts(cwd, [declared]).length === 0);
}
