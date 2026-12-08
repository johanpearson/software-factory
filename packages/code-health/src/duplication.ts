// Duplicated code: pieces of a file with the same syntax tree once variable names or literal
// values are blanked out, so a copy that only renamed things or changed its values is still a
// copy. Property names are kept: reading `a.start` and `a.end` is different code.
import { isPropertyName, type Node, nodesIn } from "./ast.ts";

/**
 * The smallest exactly copied block reported, in syntax-tree nodes. Calibrated on 2026-12-08
 * (#146) against an external tool: from 35 it still flags `engine.ts` and leaves `run-job.test.ts`,
 * whose repeated four-statement test setup is 34 nodes, and `schema.ts` alone, as that tool does.
 */
export const MIN_BLOCK_NODES = 35;

/**
 * The smallest block reported in source files, for exact copies and near-copies alike (#152). A
 * near-copy is a run of statements that matches an earlier one except for one changed statement.
 * Test files keep the larger minimum and no near-copies: a setup repeated with one line changed
 * is normal there, the external tool finds nothing in `run-job.test.ts`, and with these settings it got eight
 * findings. Measured on 2026-12-08, `engine.ts` goes from 4 findings to 9: 8 with the smaller
 * minimum alone, and 1 more from near-copies.
 */
export const MIN_SOURCE_BLOCK_NODES = 25;

/** The fewest statements in a run that may differ in one of them and still count as a near-copy. */
const MIN_NEAR_STATEMENTS = 3;

export type Blanking = "names-and-literals" | "literals";

/** A subtree's shape as a number, and its size in syntax-tree nodes. */
interface Shaped {
	id: number;
	nodes: number;
}

/** Shapes cut off at a depth depend on where the walk started, so they are not remembered. */
const FORGETFUL = { get: (): Shaped | undefined => undefined, set: (): void => {} };

const NO_BAND = (): string => "";

const NAMES = new Set(["Identifier", "PrivateIdentifier"]);

/**
 * Numbers each subtree by its shape: its node types, operators and the names not blanked, never
 * literal values. Two subtrees get the same number when they have the same shape. Each node is
 * shaped once, so shaping every statement in a file is linear in its size.
 */
export function shaper(
	blank: Blanking,
	maxDepth = Number.POSITIVE_INFINITY,
): (node: Node) => Shaped {
	const ids = new Map<string, number>();
	const memo = maxDepth === Number.POSITIVE_INFINITY ? new WeakMap<Node, Shaped>() : FORGETFUL;
	const keepsNames = blank === "literals";
	const shape = (node: Node, isProperty: boolean, depth: number): Shaped => {
		const seen = memo.get(node);
		if (seen) return seen;
		const parts = ownParts(node, isProperty || keepsNames);
		let nodes = 1;
		for (const { key, child } of depth >= maxDepth ? [] : childEntries(node)) {
			const inner = shape(child, isPropertyName(node, key), depth + 1);
			parts.push(`${key}:${inner.id}`);
			nodes += inner.nodes;
		}
		const text = parts.join(" ");
		const id = ids.get(text) ?? ids.size;
		ids.set(text, id);
		const shaped = { id, nodes };
		memo.set(node, shaped);
		return shaped;
	};
	return (node) => shape(node, false, 0);
}

/** What a node says about itself: its type, any operator, and its name if names are kept. */
function ownParts(node: Node, keepsName: boolean): string[] {
	const parts = [node.type];
	if (typeof node.operator === "string") parts.push(node.operator);
	if (keepsName && NAMES.has(node.type)) parts.push(node.name as string);
	return parts;
}

function childEntries(node: Node): { key: string; child: Node }[] {
	return Object.entries(node).flatMap(([key, value]) =>
		key === "parent" ? [] : nodesIn(value).map((child) => ({ key, child })),
	);
}

/** What to compare: a list of nodes per item, and what to blank out. */
export interface Shape<T> {
	of: (item: T) => Node[];
	blank: Blanking;
	/** Compare only this many levels down; deeper nodes are ignored. Left out: the whole tree. */
	depth?: number;
	/** Items only match when this is equal too, such as a size band. */
	band?: (item: T) => string;
}

export interface Copy<T> {
	copy: T;
	original: T;
	/** Syntax-tree nodes in the copy: a measure of size that ignores formatting. */
	nodes: number;
}

/** Each item with the same shape as an earlier item, paired with the first item of that shape. */
export function findCopies<T>(items: T[], shape: Shape<T>): Copy<T>[] {
	const shapeOf = shaper(shape.blank, shape.depth);
	const firsts = new Map<string, T>();
	return items.flatMap((item) => {
		const shaped = shape.of(item).map(shapeOf);
		const key = [...shaped.map((s) => s.id), (shape.band ?? NO_BAND)(item)].join(",");
		const nodes = shaped.reduce((sum, s) => sum + s.nodes, 0);
		const original = firsts.get(key);
		if (original === undefined) {
			firsts.set(key, item);
			return [];
		}
		return [{ copy: item, original, nodes }];
	});
}

/** A run of consecutive statements that repeats an earlier run in the file. */
export interface CopiedBlock {
	/** Source offsets of the copy. */
	start: number;
	end: number;
	/** Syntax-tree nodes in the copy. */
	nodes: number;
	/** Source offset where the first matching original starts. */
	originalStart: number;
}

/**
 * Runs of consecutive statements, anywhere in the file, whose shape matches an earlier run with
 * names and literal values blanked, at least `minNodes` syntax-tree nodes long. Overlapping
 * matches in one statement list merge into one copied block, and a copy inside another reported
 * copy is not reported again.
 */
export function findCopiedBlocks(program: Node, search: { close: boolean }): CopiedBlock[] {
	const sizes = search.close ? CLOSE_SIZES : PLAIN_SIZES;
	const shapeOf = shaper("names-and-literals");
	const lists = statementLists(program).map((nodes) =>
		nodes.map((node) => ({ node, ...shapeOf(node) })),
	);
	const seeds = lists.flatMap((list, index) => [
		...seedWindows({ list, index, minNodes: sizes.exact, near: false }),
		...(sizes.near === undefined
			? []
			: seedWindows({ list, index, minNodes: sizes.near, near: true })),
	]);
	const regions = mergeOverlapping(pairWithOriginals(seeds), lists);
	return outermost(regions);
}

const CLOSE_SIZES: BlockSizes = { exact: MIN_SOURCE_BLOCK_NODES, near: MIN_SOURCE_BLOCK_NODES };
const PLAIN_SIZES: BlockSizes = { exact: MIN_BLOCK_NODES };

/** Smallest sizes to report, in syntax-tree nodes; `near` is left out to skip near-copies. */
export interface BlockSizes {
	exact: number;
	near?: number;
}

type Statement = { node: Node } & Shaped;

/** The shortest run starting at a statement that reaches the minimum size. */
interface Window {
	list: number;
	from: number;
	to: number;
	key: string;
	start: number;
	end: number;
}

/** Everywhere code is a sequence: block bodies, switch cases, and an arrow's expression body. */
function statementLists(program: Node): Node[][] {
	const lists: Node[][] = [];
	const visit = (node: Node): void => {
		const list = statementsOf(node);
		if (list.length > 0) lists.push(list);
		for (const { child } of childEntries(node)) visit(child);
	};
	visit(program);
	return lists;
}

const BLOCK_TYPES = new Set(["Program", "BlockStatement", "StaticBlock"]);

/**
 * `import` and `export ... from` only name modules. A list of them has no logic to copy, but it
 * matched itself shifted by a few lines, so a file was penalised for how many modules it used.
 */
const isModuleLink = (node: Node): boolean =>
	node.type === "ImportDeclaration" ||
	node.type === "ExportAllDeclaration" ||
	(node.type === "ExportNamedDeclaration" && node.source != null);

function statementsOf(node: Node): Node[] {
	if (BLOCK_TYPES.has(node.type)) return nodesIn(node.body).filter((n) => !isModuleLink(n));
	if (node.type === "SwitchCase") return nodesIn(node.consequent);
	if (node.type === "ArrowFunctionExpression" && node.expression === true)
		return nodesIn(node.body);
	return [];
}

/**
 * For each start, the shortest run that reaches `minNodes`. An exact search keys it by its
 * statements; a near search keys it once per statement with that one statement left out, for
 * runs of three or more. Two runs that share a key then match even if one statement was changed,
 * so near-copies are found with a few keys per window rather than by comparing runs pairwise.
 */
function seedWindows(at: {
	list: Statement[];
	index: number;
	minNodes: number;
	near: boolean;
}): Window[] {
	const { list, index, minNodes, near } = at;
	const windows: Window[] = [];
	for (let from = 0; from < list.length; from++) {
		let nodes = 0;
		for (let to = from; to < list.length; to++) {
			nodes += list[to]?.nodes ?? 0;
			if (nodes < minNodes) continue;
			const ids = list.slice(from, to + 1).map((s) => s.id);
			const window = {
				list: index,
				from,
				to,
				start: list[from]?.node.start ?? 0,
				end: list[to]?.node.end ?? 0,
			};
			for (const key of windowKeys(ids, near)) windows.push({ ...window, key });
			break;
		}
	}
	return windows;
}

function windowKeys(ids: number[], near: boolean): string[] {
	if (!near) return [ids.join(",")];
	if (ids.length < MIN_NEAR_STATEMENTS) return [];
	return ids.map((_, skip) => ids.map((id, i) => (i === skip ? "*" : id)).join(","));
}

interface Match {
	copy: Window;
	original: Window;
}

/** Each window with the same key as an earlier window that it does not overlap. */
function pairWithOriginals(windows: Window[]): Match[] {
	const byKey = new Map<string, Window[]>();
	const sorted = [...windows].sort((a, b) => a.start - b.start);
	return sorted.flatMap((copy) => {
		const earlier = byKey.get(copy.key) ?? [];
		byKey.set(copy.key, [...earlier, copy]);
		const original = earlier.find((w) => w.end <= copy.start);
		return original ? [{ copy, original }] : [];
	});
}

/** Overlapping copied windows in the same statement list are one copied block. */
function mergeOverlapping(matches: Match[], lists: Statement[][]): CopiedBlock[] {
	const ordered = [...matches].sort(
		(a, b) => a.copy.list - b.copy.list || a.copy.from - b.copy.from,
	);
	const merged: { first: Match; list: number; from: number; to: number }[] = [];
	for (const match of ordered) {
		const last = merged.at(-1);
		if (last && overlaps(last, match.copy)) {
			last.to = Math.max(last.to, match.copy.to);
		} else {
			merged.push({
				first: match,
				list: match.copy.list,
				from: match.copy.from,
				to: match.copy.to,
			});
		}
	}
	return merged.map(({ first, list, from, to }) => {
		const statements = (lists[list] ?? []).slice(from, to + 1);
		return {
			start: first.copy.start,
			end: statements.at(-1)?.node.end ?? first.copy.end,
			nodes: statements.reduce((sum, s) => sum + s.nodes, 0),
			originalStart: first.original.start,
		};
	});
}

function overlaps(run: { list: number; to: number }, window: Window): boolean {
	return run.list === window.list && window.from <= run.to;
}

function outermost(blocks: CopiedBlock[]): CopiedBlock[] {
	const sorted = [...blocks].sort((a, b) => a.start - b.start || b.end - a.end);
	// A block inside a dropped one is inside the block that dropped it too, so checking against
	// every earlier block gives the same answer as checking against the kept ones.
	return sorted.filter(
		(block, i) =>
			!sorted.slice(0, i).some((outer) => outer.start <= block.start && block.end <= outer.end),
	);
}
