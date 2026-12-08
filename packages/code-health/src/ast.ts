// Loose ESTree helpers over the oxc AST. Only `type`, offsets and named child keys are relied on.
export interface Node {
	type: string;
	start: number;
	end: number;
	[key: string]: unknown;
}

export const FUNCTION_TYPES = new Set([
	"FunctionDeclaration",
	"FunctionExpression",
	"ArrowFunctionExpression",
]);
export const LOOP_TYPES = new Set([
	"ForStatement",
	"ForInStatement",
	"ForOfStatement",
	"WhileStatement",
	"DoWhileStatement",
]);
export const LOGICAL_OPERATORS = new Set(["&&", "||", "??"]);

export function isNode(value: unknown): value is Node {
	return typeof value === "object" && value !== null && typeof (value as Node).type === "string";
}

export function children(node: Node): Node[] {
	return Object.entries(node).flatMap(([key, value]) => {
		if (key === "parent") return [];
		return (Array.isArray(value) ? value : [value]).filter(isNode);
	});
}

/** `else if` continues its `if`'s nesting level instead of going one deeper. */
export function isElseIf(node: Node, child: Node): boolean {
	return node.type === "IfStatement" && child === node.alternate && child.type === "IfStatement";
}

export function isFunction(node: Node): boolean {
	return FUNCTION_TYPES.has(node.type) && node.body != null;
}

export function opensNesting(node: Node): boolean {
	return (
		node.type === "IfStatement" ||
		node.type === "SwitchStatement" ||
		node.type === "CatchClause" ||
		LOOP_TYPES.has(node.type)
	);
}
