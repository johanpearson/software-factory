import { globSync, lstatSync } from "node:fs";
import type { ProducedArtefact } from "@factory/contracts";

/**
 * Returns the declared artefacts that have no matching file in the worktree. A match must be a
 * non-empty regular file: a symlink could point outside the worktree, and an empty file is what
 * an agent leaves behind when it stops early.
 *
 * "Committed" is not checked here; the worker commits what it finds (#51).
 */
export function missingArtefacts(
	cwd: string,
	produces: readonly ProducedArtefact[],
): ProducedArtefact[] {
	return produces.filter(({ path }) => {
		const matches = globSync(path, { cwd });
		return !matches.some((match) => {
			try {
				const stat = lstatSync(`${cwd}/${match}`);
				return stat.isFile() && stat.size > 0;
			} catch {
				return false;
			}
		});
	});
}
