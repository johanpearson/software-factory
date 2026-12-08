// Complexity measures for one function body. Nested functions are left to their own measurement.
import {
	children,
	isElseIf,
	isFunction,
	LOGICAL_OPERATORS,
	LOOP_TYPES,
	type Node,
	opensNesting,
} from "./ast.ts";

export interface ConditionInfo {
	line: number;
	/** `&&`, `||` and `??` operators in one branch condition. */
	operators: number;
}

const BRANCH_TYPES = new Set([
	"IfStatement",
	"ConditionalExpression",
	"WhileStatement",
	"DoWhileStatement",
	"ForStatement",
]);

export function branchCondition(
	node: Node,
	lineOf: (offset: number) => number,
): ConditionInfo | undefined {
	const test = BRANCH_TYPES.has(node.type) ? (node.test as Node | null) : null;
	if (!test) return undefined;
	const operators = countLogical(test);
	return operators > 0 ? { line: lineOf(test.start), operators } : undefined;
}

function countLogical(node: Node): number {
	if (isFunction(node)) return 0;
	let count =
		node.type === "LogicalExpression" && LOGICAL_OPERATORS.has(node.operator as string) ? 1 : 0;
	for (const child of children(node)) count += countLogical(child);
	return count;
}

/**
 * Cognitive complexity after SonarSource's definition: +1 for each break in linear flow, plus
 * the current nesting for structures that nest. Nested functions are measured on their own.
 */
export function cognitiveComplexity(body: Node): number {
	let total = 0;
	const walk = (node: Node, nesting: number): void => {
		if (node !== body && isFunction(node)) return;
		if (node.type === "IfStatement") {
			total += 1 + nesting;
			walkIf(node, nesting);
		} else if (node.type === "LogicalExpression") {
			total += logicalSequences(node);
			for (const operand of logicalOperands(node)) walk(operand, nesting);
		} else if (NESTING_STRUCTURES.has(node.type)) {
			total += 1 + nesting;
			for (const child of children(node)) walk(child, nesting + 1);
		} else {
			if (isLabelledJump(node)) total += 1;
			for (const child of children(node)) walk(child, nesting);
		}
	};
	const walkIf = (node: Node, nesting: number): void => {
		walk(node.test as Node, nesting);
		walk(node.consequent as Node, nesting + 1);
		walkElse(node.alternate as Node | null, nesting);
	};
	const walkElse = (alternate: Node | null, nesting: number): void => {
		if (!alternate) return;
		total += 1;
		if (alternate.type === "IfStatement") walkIf(alternate, nesting);
		else walk(alternate, nesting + 1);
	};
	walk(body, 0);
	return total;
}

const NESTING_STRUCTURES = new Set([
	...LOOP_TYPES,
	"ConditionalExpression",
	"SwitchStatement",
	"CatchClause",
]);

function isLabelledJump(node: Node): boolean {
	return (
		(node.type === "BreakStatement" || node.type === "ContinueStatement") && node.label != null
	);
}

/** Operands of a chain of logical operators, in source order. */
function logicalOperands(node: Node): Node[] {
	if (node.type !== "LogicalExpression") return [node];
	return [...logicalOperands(node.left as Node), ...logicalOperands(node.right as Node)];
}

/** One point per run of the same operator: `a && b && c || d` scores 2. */
function logicalSequences(node: Node): number {
	const operators: string[] = [];
	const collect = (n: Node): void => {
		if (n.type !== "LogicalExpression") return;
		collect(n.left as Node);
		operators.push(n.operator as string);
		collect(n.right as Node);
	};
	collect(node);
	return operators.filter((op, i) => op !== operators[i - 1]).length;
}

export function countBumps(body: Node): number {
	if (body.type !== "BlockStatement") return 0;
	return (body.body as Node[]).filter((statement) => nestingDepth(statement, 0) >= 2).length;
}

function nestingDepth(node: Node, depth: number): number {
	if (isFunction(node)) return depth;
	const here = opensNesting(node) ? depth + 1 : depth;
	let deepest = here;
	for (const child of children(node)) {
		deepest = Math.max(deepest, nestingDepth(child, isElseIf(node, child) ? depth : here));
	}
	return deepest;
}
