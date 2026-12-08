const RUN_BRANCH = /^factory\/run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns the branch if it has the shape `runBranch` makes; anything else is refused. */
export function runBranchOnly(branch: string): string {
	if (!RUN_BRANCH.test(branch)) throw new Error(`"${branch}" is not a run branch`);
	return branch;
}
