import { ArtefactVerificationError } from "@factory/engine";

export interface ArtefactRef {
	repo: string;
	path: string;
	/** A branch to watch, such as a run branch. */
	ref?: string;
}

function isBranchName(name: string): boolean {
	return /^[A-Za-z0-9._/-]{1,250}$/.test(name) && !/^[-/]|\.\.|\/\/|\/$/.test(name);
}

function isRepoRelative(path: string): boolean {
	return !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

/** Validates the reference before any request. Returns the path. */
export function checkedRef(allowedRepos: ReadonlySet<string>, ref: ArtefactRef): string {
	// The ref goes into a query string; allow only what a branch name needs.
	if (ref.ref !== undefined && !isBranchName(ref.ref)) {
		throw new ArtefactVerificationError(`${ref.ref.slice(0, 40)} is not a valid branch name`);
	}
	if (!allowedRepos.has(ref.repo)) {
		throw new ArtefactVerificationError(`repository ${ref.repo} is not configured for artefacts`);
	}
	if (!isRepoRelative(ref.path)) {
		throw new ArtefactVerificationError(`${ref.path} is not a repository-relative path`);
	}
	return ref.path;
}
