// Copied functions and copied blocks of statements within one file.
import type { Node } from "./ast.ts";
import { type CopiedBlock, findCopiedBlocks, findCopies, shaper } from "./duplication.ts";
import type { Duplicate, Found, LineOf } from "./metrics.ts";

export interface DuplicateSearch {
	program: Node;
	found: Found[];
	lineOf: LineOf;
	close: boolean;
}

/** A copy found in the file, with the source range it covers. */
interface Located {
	start: number;
	end: number;
	duplicate: Duplicate;
}

/**
 * Copied functions and copied blocks of statements. A copy inside another copy, of either kind,
 * is not reported again.
 */
export function findDuplicates(search: DuplicateSearch): Duplicate[] {
	const blocks = findCopiedBlocks(search.program, { close: search.close }).map((block) =>
		copiedBlock(block, search),
	);
	const similar = search.close ? similarFunctions(search) : [];
	const copies = [...copiedFunctions(search), ...similar, ...blocks].sort(
		(a, b) => a.start - b.start || b.end - a.end,
	);
	const kept: Located[] = [];
	for (const copy of copies) {
		if (!kept.some((outer) => outer.start <= copy.start && copy.end <= outer.end)) kept.push(copy);
	}
	return kept.map(({ duplicate }) => duplicate);
}

function copiedFunctions({ found, lineOf }: DuplicateSearch): Located[] {
	const shape = { of: (fn: Found) => [fn.node], blank: "names-and-literals" } as const;
	return findCopies(found, shape).map(({ copy, original, nodes }) => ({
		start: copy.node.start,
		end: copy.node.end,
		duplicate: {
			kind: "function",
			name: copy.metrics.name,
			line: copy.metrics.line,
			lines: lineOf(copy.node.end) - copy.metrics.line + 1,
			nodes,
			original: { name: original.metrics.name, line: original.metrics.line },
		},
	}));
}

/**
 * Small named functions with the same outline: the same parameters and the same shape of body
 * down to a few levels, though the code inside differs. Like `completeStep` and `failStep`, which
 * return a call with one callback and differ only in what the callback builds (#152).
 */
function similarFunctions({ found, lineOf }: DuplicateSearch): Located[] {
	const eligible = found.filter(
		(fn) => fn.ownName !== undefined && fn.metrics.span >= SIMILAR_MIN_LINES,
	);
	const size = shaper("names-and-literals");
	const shape = {
		of: (fn: Found) => [fn.node],
		blank: "names-and-literals",
		depth: SIMILAR_DEPTH,
		band: (fn: Found) => String(Math.floor(Math.log(size(fn.node).nodes) * SIZE_BANDS)),
	} as const;
	return findCopies(eligible, shape).map(({ copy, original }) => ({
		start: copy.node.start,
		end: copy.node.end,
		duplicate: {
			kind: "outline",
			name: copy.metrics.name,
			line: copy.metrics.line,
			lines: lineOf(copy.node.end) - copy.metrics.line + 1,
			nodes: size(copy.node).nodes,
			original: { name: original.metrics.name, line: original.metrics.line },
		},
	}));
}

/**
 * Calibrated on `engine.ts` against an external code-health tool's list of 33 duplicated
 * functions there (2026-12-08, #152). Comparing only the function's outline (its parameters,
 * return type and body) and its size band finds 16 of them, with 4 it does not list; comparing
 * one level deeper finds 9. With no size band, the outline alone found 23 but flagged unrelated
 * functions across the repo (`findDuplicates` "repeats" `lineIndex`).
 */
const SIMILAR_MIN_LINES = 10;
const SIMILAR_DEPTH = 1;
/** Sizes are grouped in bands of this many per factor of e: about 1.6 times apart. */
const SIZE_BANDS = 2;

function copiedBlock(block: CopiedBlock, { found, lineOf }: DuplicateSearch): Located {
	const line = lineOf(block.start);
	const original = {
		name: enclosingName(found, block.originalStart),
		line: lineOf(block.originalStart),
	};
	const name = enclosingName(found, block.start);
	const lines = lineOf(block.end) - line + 1;
	return {
		start: block.start,
		end: block.end,
		duplicate: { kind: "block", name, line, lines, nodes: block.nodes, original },
	};
}

/** The innermost function around an offset; functions are found outermost first. */
function enclosingName(found: Found[], offset: number): string {
	const around = found.filter(({ node }) => node.start <= offset && offset < node.end);
	return around.at(-1)?.metrics.name ?? "(top level)";
}
