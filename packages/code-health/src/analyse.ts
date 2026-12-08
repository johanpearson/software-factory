// Turns one source file into the measurements the rules score. Pure: source text in, metrics out.
import { parseSync } from "oxc-parser";
import { children, isElseIf, isFunction, LOOP_TYPES, type Node, opensNesting } from "./ast.ts";
import {
	branchCondition,
	type ConditionInfo,
	cognitiveComplexity,
	countBumps,
} from "./complexity.ts";

export type { Node } from "./ast.ts";
export type { ConditionInfo } from "./complexity.ts";

export interface FunctionMetrics {
	name: string;
	line: number;
	/** Lines the function spans, minus lines of functions nested inside it. */
	lines: number;
	params: number;
	stringParams: number;
	/** Parameters with a written type annotation. */
	typedParams: number;
	/** Parameters typed as a bare `string`, `number`, `boolean` or `bigint`. */
	primitiveParams: number;
	cognitive: number;
	cyclomatic: number;
	/** Deepest nesting of control structures; `else if` does not add a level. */
	maxNesting: number;
	/** Top-level statements of the body that nest control structures two or more deep. */
	bumps: number;
	conditions: ConditionInfo[];
}

export interface AssertionBlock {
	line: number;
	length: number;
}

export interface FileMetrics {
	lines: number;
	functions: FunctionMetrics[];
	/** Functions with a name of their own: declarations, methods and named function values. */
	namedFunctions: number;
	/** Runs of consecutive `expect(...)` statements. */
	assertionBlocks: AssertionBlock[];
}

export class ParseError extends Error {
	override name = "ParseError";
}

export function analyse(filename: string, source: string): FileMetrics {
	const result = parseSync(filename, source);
	if (result.errors.length > 0) {
		throw new ParseError(`${filename}: ${result.errors[0]?.message ?? "cannot parse"}`);
	}
	const lineStarts = [0];
	for (let i = 0; i < source.length; i++) if (source[i] === "\n") lineStarts.push(i + 1);
	const lineOf = (offset: number): number => {
		let lo = 0;
		let hi = lineStarts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if ((lineStarts[mid] ?? 0) <= offset) lo = mid;
			else hi = mid - 1;
		}
		return lo + 1;
	};

	const functions: FunctionMetrics[] = [];
	let namedFunctions = 0;
	const visit = (node: Node, parent: Node | undefined, outer: string | undefined): void => {
		let inside = outer;
		if (isFunction(node)) {
			const name = functionName(node, parent);
			if (name.named) namedFunctions++;
			// An unnamed callback is reported under the function that contains it.
			inside = name.named || !outer ? name.text : `${outer} › ${name.text}`;
			functions.push(measureFunction(node, inside, lineOf));
		}
		for (const child of children(node)) visit(child, node, inside);
	};
	const program = result.program as unknown as Node;
	visit(program, undefined, undefined);

	const text = source.endsWith("\n") ? source.slice(0, -1) : source;
	return {
		lines: text === "" ? 0 : text.split("\n").length,
		functions,
		namedFunctions,
		assertionBlocks: findAssertionBlocks(program, lineOf),
	};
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
): FunctionMetrics {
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

function addsPath(node: Node): boolean {
	if (node.type === "IfStatement" || node.type === "ConditionalExpression") return true;
	if (node.type === "CatchClause" || LOOP_TYPES.has(node.type)) return true;
	if (node.type === "SwitchCase") return node.test != null;
	if (node.type === "LogicalExpression") return true;
	return false;
}

function findAssertionBlocks(program: Node, lineOf: (offset: number) => number): AssertionBlock[] {
	const blocks: AssertionBlock[] = [];
	const visit = (node: Node): void => {
		const statements =
			node.type === "BlockStatement" || node.type === "Program" ? (node.body as Node[]) : [];
		let run: Node[] = [];
		const flush = () => {
			if (run.length > 1 && run[0]) blocks.push({ line: lineOf(run[0].start), length: run.length });
			run = [];
		};
		for (const statement of statements) {
			if (isAssertion(statement)) run.push(statement);
			else flush();
		}
		flush();
		for (const child of children(node)) visit(child);
	};
	visit(program);
	return blocks;
}

/** An expression statement whose call chain starts at `expect(...)`, awaited or not. */
function isAssertion(statement: Node): boolean {
	if (statement.type !== "ExpressionStatement") return false;
	let node = statement.expression as Node;
	for (;;) {
		if (node.type === "AwaitExpression") node = node.argument as Node;
		else if (node.type === "CallExpression") node = node.callee as Node;
		else if (node.type === "MemberExpression") node = node.object as Node;
		else return node.type === "Identifier" && node.name === "expect";
	}
}
