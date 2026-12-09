// Checks for `parallel` steps and their branches, kept apart from the general graph checks in
// workflow.ts. Only types are imported from there, so the two files do not depend on each other
// at runtime.
import type { Issue, Steps } from "./workflow.ts";

const JOIN = "$join";

/** The steps of a definition, and which parallel step each branch belongs to. */
interface Graph {
	steps: Steps;
	owners: Map<string, string>;
}

/**
 * The parallel step each branch belongs to, by branch key. In a valid definition each branch has
 * one owner; otherwise the first claim wins and `branchIssues` reports the second.
 */
export function branchOwners(steps: Steps): Map<string, string> {
	const owners = new Map<string, string>();
	for (const [key, step] of Object.entries(steps)) {
		if (step.type !== "parallel") continue;
		for (const branch of step.branches) if (!owners.has(branch)) owners.set(branch, key);
	}
	return owners;
}

const graphOf = (steps: Steps): Graph => ({ steps, owners: branchOwners(steps) });

interface BranchSlot {
	parallelKey: string;
	branches: string[];
	index: number;
}

/** The first thing wrong with one branch of a parallel step, if anything. */
function branchProblem(graph: Graph, slot: BranchSlot): string | null {
	const branch = slot.branches[slot.index] ?? "";
	if (graph.steps[branch]?.type !== "agent_task") return `"${branch}" must be an agent_task step`;
	if (slot.branches.indexOf(branch) !== slot.index) return `duplicate branch "${branch}"`;
	const owner = graph.owners.get(branch);
	return owner === slot.parallelKey ? null : `"${branch}" is already a branch of "${owner}"`;
}

function branchIssues(graph: Graph, parallelKey: string): Issue[] {
	const step = graph.steps[parallelKey];
	if (step?.type !== "parallel") return [];
	return step.branches.flatMap((_, index) => {
		const message = branchProblem(graph, { parallelKey, branches: step.branches, index });
		return message ? [{ path: ["steps", parallelKey, "branches", index], message }] : [];
	});
}

/** The first thing wrong with one transition of a step, if anything. */
function joinProblem(graph: Graph, move: { from: string; to: string }): string | null {
	const isBranch = graph.owners.has(move.from);
	if (isBranch && move.to !== JOIN) return `branch "${move.from}" may only transition to ${JOIN}`;
	if (!isBranch && move.to === JOIN) return `${JOIN} is only for the branches of a parallel step`;
	const owner = graph.owners.get(move.to);
	return owner ? `"${move.to}" is a branch and can only be run by "${owner}"` : null;
}

/** A branch ends by joining; nothing else may lead into it except its parallel step. */
function joinIssues(graph: Graph, from: string): Issue[] {
	return (graph.steps[from]?.next ?? []).flatMap((t, i) => {
		const message = joinProblem(graph, { from, to: t.to });
		return message ? [{ path: ["steps", from, "next", i, "to"], message }] : [];
	});
}

export function parallelIssues(def: { start: string; steps: Steps }): Issue[] {
	const graph = graphOf(def.steps);
	const startIssue: Issue[] = graph.owners.has(def.start)
		? [{ path: ["start"], message: `"${def.start}" is a branch and cannot be the start step` }]
		: [];
	return [
		...startIssue,
		...Object.keys(def.steps).flatMap((key) => [
			...branchIssues(graph, key),
			...joinIssues(graph, key),
		]),
	];
}
