// Complexity measures for one function body. Nested functions are left to their own measurement.
import { children, isFunction, LOGICAL_OPERATORS, type Node } from "./ast.ts";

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
