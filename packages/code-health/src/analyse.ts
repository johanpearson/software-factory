// Turns one source file into the measurements the rules score. Pure: source text in, metrics out.
import { parseSync } from "oxc-parser";
import { type AssertionBlock, findAssertionBlocks } from "./assertions.ts";
import {
	children,
	isElseIf,
	isFunction,
	LOOP_TYPES,
	type Node,
	opensNesting,
	referencedNames,
} from "./ast.ts";
import { cohesion } from "./cohesion.ts";
import {
	branchCondition,
	type ConditionInfo,
	cognitiveComplexity,
	countBumps,
} from "./complexity.ts";
import { type CopiedBlock, findCopiedBlocks, findCopies, shaper } from "./duplication.ts";

export type { AssertionBlock } from "./assertions.ts";
export type { Node } from "./ast.ts";
export type { ConditionInfo } from "./complexity.ts";

export interface FunctionMetrics {
	name: string;
	line: number;
	/** Lines the function spans, minus lines of functions nested inside it. */
	lines: number;
	/** Lines the function spans, nested functions included. */
	span: number;
	/** Declared, a method or bound to a name; false for a callback. */
	named: boolean;
	params: number;
	stringParams: number;
	/** Parameters with a written type annotation. */
	typedParams: number;
	/** Parameters typed as a bare `string`, `number`, `boolean` or `bigint`. */
	primitiveParams: number;
	cognitive: number;
	cyclomatic: number;
	/**
	 * For an outermost named function, its cyclomatic complexity with its nested functions folded
	 * in, as CodeScene measures it; for any other function, its own.
	 */
	cyclomaticTotal: number;
	/** Nested inside a named function, which carries its complexity. */
	insideNamed: boolean;
	/** Deepest nesting of control structures; `else if` does not add a level. */
	maxNesting: number;
	/** Top-level statements of the body that nest control structures two or more deep. */
	bumps: number;
	conditions: ConditionInfo[];
	/** Other functions in the file that use this one by name. */
	callers: number;
}

/**
 * Code that repeats earlier code in the file with only names or values changed: a whole
 * function, or a run of statements inside one (or at the top level).
 */
export interface Duplicate {
	/** `outline`: a function with the same outline and size as another, not the same code. */
	kind: "function" | "block" | "outline";
	/** The copied function, or for a block the function it is in. */
	name: string;
	line: number;
	/** Lines the copy spans, nested functions included. */
	lines: number;
	/** Syntax-tree nodes in the copy: its size, whatever the formatting. */
	nodes: number;
	original: { name: string; line: number };
}

export interface FileMetrics {
	lines: number;
	functions: FunctionMetrics[];
	/** Functions with a name of their own: declarations, methods and named function values. */
	namedFunctions: number;
	/** LCOM4: unrelated groups among the module's functions, classes and top-level code. */
	cohesion: number;
	duplicates: Duplicate[];
	/** Runs of consecutive `expect(...)` statements. */
	assertionBlocks: AssertionBlock[];
}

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

function lineIndex(source: string): (offset: number) => number {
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

/** A function found in the file, before callers are counted across the file. */
interface Found {
	node: Node;
	/** The name other code can use it by; undefined for a callback. */
	ownName: string | undefined;
	/** Names its own body reads, nested functions left out. */
	uses: Set<string>;
	metrics: Omit<FunctionMetrics, "callers">;
}

function findFunctions(program: Node, lineOf: (offset: number) => number): Found[] {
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

function foundFunction(node: Node, at: Context, lineOf: (offset: number) => number): Found {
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

interface DuplicateSearch {
	program: Node;
	found: Found[];
	lineOf: (offset: number) => number;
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
function findDuplicates(search: DuplicateSearch): Duplicate[] {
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
 * Calibrated on `engine.ts` against the 33 functions CodeScene reports there (read from the
 * editor's diagnostics on 2026-12-08, #152). Comparing only the function's outline (its
 * parameters, return type and body) and its size band finds 16 of them, with 4 it does not list;
 * comparing one level deeper finds 9. With no size band, the outline alone found 23 but flagged
 * unrelated functions across the repo (`findDuplicates` "repeats" `lineIndex`).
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

const NAMING_PARENTS: Record<string, string> = {
	MethodDefinition: "key",
	Property: "key",
	PropertyDefinition: "key",
	VariableDeclarator: "id",
};

function functionName(node: Node, parent: Node | undefined): { text: string; named: boolean } {
	const id = node.id as Node | null | undefined;
	if (id?.type === "Identifier") return { text: id.name as string, named: true };
	const nameKey = parent ? NAMING_PARENTS[parent.type] : undefined;
	if (parent && nameKey) return { text: keyText(parent[nameKey] as Node), named: true };
	if (parent?.type === "CallExpression") return { text: callbackName(parent), named: false };
	return { text: "(anonymous)", named: false };
}

/** Test callbacks read best by their title: it("names the file", () => ...). */
function callbackName(call: Node): string {
	const callee = call.callee as Node;
	const target = callee.type === "MemberExpression" ? (callee.property as Node) : callee;
	const calleeText = keyText(target);
	const first = (call.arguments as Node[])[0];
	if (first?.type === "Literal" && typeof first.value === "string") {
		return `${calleeText}("${first.value}")`;
	}
	return `${calleeText}(callback)`;
}

function keyText(key: Node): string {
	if (key.type === "Identifier" || key.type === "PrivateIdentifier") return key.name as string;
	if (key.type === "Literal") return String(key.value);
	return "(expression)";
}

function measureFunction(
	fn: Node,
	name: string,
	lineOf: (offset: number) => number,
): Omit<FunctionMetrics, "callers" | "named" | "cyclomaticTotal" | "insideNamed"> {
	const params = (fn.params as Node[]).map(unwrapParam);
	const body = fn.body as Node;
	let nestedLines = 0;
	const conditions: ConditionInfo[] = [];
	let cyclomatic = 1;
	let maxNesting = 0;

	// One pass collects everything except cognitive complexity, which has its own rules.
	const walk = (node: Node, depth: number): void => {
		if (node !== body && isFunction(node)) {
			nestedLines += lineOf(node.end) - lineOf(node.start) + 1;
			return;
		}
		const next = opensNesting(node) ? depth + 1 : depth;
		maxNesting = Math.max(maxNesting, next);
		if (addsPath(node)) cyclomatic++;
		const condition = branchCondition(node, lineOf);
		if (condition) conditions.push(condition);
		for (const child of children(node)) walk(child, isElseIf(node, child) ? depth : next);
	};
	walk(body, 0);

	const span = lineOf(fn.end) - lineOf(fn.start) + 1;
	return {
		name,
		line: lineOf(fn.start),
		lines: span - nestedLines,
		span,
		params: params.length,
		stringParams: params.filter(isStringTyped).length,
		typedParams: params.filter((p) => annotatedType(p) !== undefined).length,
		primitiveParams: params.filter((p) => PRIMITIVE_TYPES.has(annotatedType(p) ?? "")).length,
		cognitive: cognitiveComplexity(body),
		cyclomatic,
		maxNesting,
		bumps: countBumps(body),
		conditions,
	};
}

function unwrapParam(param: Node): Node {
	if (param.type === "TSParameterProperty") return unwrapParam(param.parameter as Node);
	if (param.type === "AssignmentPattern") return param.left as Node;
	return param;
}

const PRIMITIVE_TYPES = new Set([
	"TSStringKeyword",
	"TSNumberKeyword",
	"TSBooleanKeyword",
	"TSBigIntKeyword",
]);

/** The node type of a parameter's written annotation, if it has one. */
function annotatedType(param: Node): string | undefined {
	const annotation = param.typeAnnotation as Node | null | undefined;
	return (annotation?.typeAnnotation as Node | undefined)?.type;
}

function isStringTyped(param: Node): boolean {
	return annotatedType(param) === "TSStringKeyword";
}

/**
 * Counted as CodeScene counts them, fitted on 19 functions it measured: `throw` and each `?.`
 * chain add a path, `??` does not.
 */
const PATH_TYPES = new Set([
	...LOOP_TYPES,
	"IfStatement",
	"ConditionalExpression",
	"CatchClause",
	"ThrowStatement",
	"ChainExpression",
]);

function addsPath(node: Node): boolean {
	if (node.type === "SwitchCase") return node.test != null;
	if (node.type === "LogicalExpression") return node.operator !== "??";
	return PATH_TYPES.has(node.type);
}
