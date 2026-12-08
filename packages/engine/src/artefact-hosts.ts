// What the host supplies because artefact content lives in git (ADR 0007), not in the database.

/**
 * Looks up what a bound artefact is *now*. Content lives in git (ADR 0007), so the engine
 * cannot read it; the host supplies this. Returns null when the path no longer exists.
 */
export interface ArtefactResolver {
	current(ref: {
		repo: string;
		path: string;
		/** The branch the document was pushed to; absent means the default branch. */
		ref?: string;
	}): Promise<{ commitSha: string; contentHash: string } | null>;
}

/**
 * Reads a bound artefact's bytes at exactly its recorded commit. Like the resolver, the host
 * supplies it, because content lives in git (ADR 0007).
 */
export interface ArtefactReader {
	read(ref: { repo: string; path: string; commitSha: string }): Promise<Uint8Array | null>;
}
