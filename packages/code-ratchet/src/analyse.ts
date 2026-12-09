// Turns one source file into the measurements the rules score. Pure: source text in, metrics out.
import { parseSync } from "oxc-parser";
import { findAssertionBlocks } from "./assertions.ts";
import { children, isFunction, type Node, referencedNames } from "./ast.ts";
import { cohesion } from "./cohesion.ts";
import { findDuplicates } from "./file-duplicates.ts";
import { measureFunction } from "./function-measure.ts";
import { functionName } from "./function-names.ts";
import type { FileMetrics, Found, LineOf } from "./metrics.ts";

export type { AssertionBlock } from "./assertions.ts";
export type { Node } from "./ast.ts";
export type { ConditionInfo } from "./complexity.ts";
export type { Duplicate, FileMetrics, FunctionMetrics } from "./metrics.ts";

export class ParseError extends Error {
	override name = "ParseError";
}

export interface AnalyseOptions {
	/** Search source files more closely for duplicated blocks: a smaller minimum, and near-copies. */
	closeDuplicates?: boolean;
}

export function analyse(
	filename: string,
	source: string,
	{ closeDuplicates = false }: AnalyseOptions = {},
): FileMetrics {
	const result = parseSync(filename, source);
	if (result.errors.length > 0) {
		throw new ParseError(`${filename}: ${result.errors[0]?.message ?? "cannot parse"}`);
	}
	const program = result.program as unknown as Node;
	const lineOf = lineIndex(source);
	const found = findFunctions(program, lineOf);
	const text = source.endsWith("\n") ? source.slice(0, -1) : source;
	return {
		lines: text === "" ? 0 : text.split("\n").length,
		functions: found.map((fn) => ({ ...fn.metrics, callers: callersOf(fn, found) })),
		namedFunctions: found.filter((fn) => fn.ownName !== undefined).length,
		cohesion: cohesion(program),
		duplicates: findDuplicates({ program, found, lineOf, close: closeDuplicates }),
		assertionBlocks: findAssertionBlocks(program, lineOf),
	};
}

function lineIndex(source: string): LineOf {
	const lineStarts = [0];
	for (let i = 0; i < source.length; i++) if (source[i] === "\n") lineStarts.push(i + 1);
	return (offset) => {
		let lo = 0;
		let hi = lineStarts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if ((lineStarts[mid] ?? 0) <= offset) lo = mid;
			else hi = mid - 1;
		}
		return lo + 1;
	};
}

function findFunctions(program: Node, lineOf: LineOf): Found[] {
	const found: Found[] = [];
	const visit = (node: Node, at: Context): void => {
		let next: Context = { ...at, parent: node };
		if (isFunction(node)) {
			const fn = foundFunction(node, at, lineOf);
			found.push(fn);
			if (at.root) at.root.metrics.cyclomaticTotal += fn.metrics.cyclomatic - 1;
			const root = at.root ?? (fn.ownName === undefined ? undefined : fn);
			next = { parent: node, outer: fn.metrics.name, root };
		}
		for (const child of children(node)) visit(child, next);
	};
	visit(program, {});
	return found;
}

/** Where the walk is: the parent node, the enclosing function's name, and the outermost named function. */
interface Context {
	parent?: Node;
	outer?: string;
	root?: Found | undefined;
}

function foundFunction(node: Node, at: Context, lineOf: LineOf): Found {
	const name = functionName(node, at.parent);
	// An unnamed callback is reported under the function that contains it.
	const display = name.named || !at.outer ? name.text : `${at.outer} › ${name.text}`;
	const metrics = measureFunction(node, display, lineOf);
	return {
		node,
		ownName: name.named ? name.text : undefined,
		uses: referencedNames(node.body as Node, { nested: false }),
		metrics: {
			...metrics,
			named: name.named,
			cyclomaticTotal: metrics.cyclomatic,
			insideNamed: at.root !== undefined,
		},
	};
}

function callersOf(fn: Found, all: Found[]): number {
	const name = fn.ownName;
	if (name === undefined) return 0;
	return all.filter((other) => other !== fn && other.uses.has(name)).length;
}
