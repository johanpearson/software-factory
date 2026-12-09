// The per-function measurements: size, parameters, paths, nesting and branch conditions.
import { children, isFunction, LOOP_TYPES, type Node } from "./ast.ts";
import { cognitiveComplexity } from "./cognitive.ts";
import { branchCondition, type ConditionInfo } from "./complexity.ts";
import type { FunctionMetrics, LineOf } from "./metrics.ts";
import { countNestedBlocks, levelInside, levelOfChild } from "./nesting.ts";

export function measureFunction(
	fn: Node,
	name: string,
	lineOf: LineOf,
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
		const next = levelInside(node, depth);
		maxNesting = Math.max(maxNesting, next);
		if (addsPath(node)) cyclomatic++;
		const condition = branchCondition(node, lineOf);
		if (condition) conditions.push(condition);
		for (const child of children(node)) walk(child, levelOfChild(node, child, depth));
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
		nestedBlocks: countNestedBlocks(body),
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
 * `throw` and each `?.` chain add a path: each is a way out of the function, or past part of it.
 * `??` does not, because it only supplies a default value.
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
