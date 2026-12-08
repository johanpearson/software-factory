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

/** The nodes held by one property of a node: none, one, or a list. */
export function nodesIn(value: unknown): Node[] {
	return (Array.isArray(value) ? value : [value]).filter(isNode);
}

export function children(node: Node): Node[] {
	return Object.entries(node).flatMap(([key, value]) => (key === "parent" ? [] : nodesIn(value)));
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

/** Keys whose subtrees read no variable: types, and the back-link to the parent. */
const NOT_CODE_KEYS = new Set([
	"parent",
	"typeAnnotation",
	"returnType",
	"typeParameters",
	"typeArguments",
	"superTypeArguments",
	"implements",
]);
const KEYED_TYPES = new Set(["Property", "MethodDefinition", "PropertyDefinition"]);

/**
 * Names a piece of code reads: identifiers in reference position, and `this.name` members.
 * Matched by name, without regard to shadowing. Nested functions are included only on request.
 */
export function referencedNames(root: Node, scope: { nested: boolean }): Set<string> {
	const names = new Set<string>();
	collectNames(root, { names, skipFunctions: !scope.nested });
	return names;
}

function collectNames(node: Node, into: { names: Set<string>; skipFunctions: boolean }): void {
	if (node.type === "Identifier") into.names.add(node.name as string);
	for (const child of codeChildren(node)) {
		if (into.skipFunctions && isFunction(child)) continue;
		collectNames(child, into);
	}
}

/** Children that hold code: not types, and not names of properties. */
function codeChildren(node: Node): Node[] {
	return Object.entries(node).flatMap(([key, value]) =>
		NOT_CODE_KEYS.has(key) || namesAProperty(node, key) ? [] : nodesIn(value),
	);
}

/** `a.b` and `{ b: 1 }` name a property, not a variable. */
export function isPropertyName(node: Node, key: string): boolean {
	if (node.computed === true) return false;
	if (node.type === "MemberExpression") return key === "property";
	return key === "key" && KEYED_TYPES.has(node.type);
}

/** A property name, except `this.b`, which reads a member of the same class. */
function namesAProperty(node: Node, key: string): boolean {
	if (node.type === "MemberExpression" && (node.object as Node).type === "ThisExpression") {
		return false;
	}
	return isPropertyName(node, key);
}
