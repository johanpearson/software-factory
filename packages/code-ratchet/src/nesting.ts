// How deep control structures nest. `else if` continues its `if`'s level instead of going one
// deeper, so a chain of them does not read as a pyramid.
import { children, isFunction, LOOP_TYPES, type Node } from "./ast.ts";

function opensNesting(node: Node): boolean {
	return (
		node.type === "IfStatement" ||
		node.type === "SwitchStatement" ||
		node.type === "CatchClause" ||
		LOOP_TYPES.has(node.type)
	);
}

function isElseIf(node: Node, child: Node): boolean {
	return node.type === "IfStatement" && child === node.alternate && child.type === "IfStatement";
}

/** The level of the code inside `node`, given the level `node` itself is at. */
export function levelInside(node: Node, depth: number): number {
	return opensNesting(node) ? depth + 1 : depth;
}

/** The level `child` is at: one deeper than `node` if `node` opens a level, except for `else if`. */
export function levelOfChild(node: Node, child: Node, depth: number): number {
	return isElseIf(node, child) ? depth : levelInside(node, depth);
}

export function countNestedBlocks(body: Node): number {
	if (body.type !== "BlockStatement") return 0;
	return (body.body as Node[]).filter((statement) => nestingDepth(statement, 0) >= 2).length;
}

function nestingDepth(node: Node, depth: number): number {
	if (isFunction(node)) return depth;
	let deepest = levelInside(node, depth);
	for (const child of children(node)) {
		deepest = Math.max(deepest, nestingDepth(child, levelOfChild(node, child, depth)));
	}
	return deepest;
}
