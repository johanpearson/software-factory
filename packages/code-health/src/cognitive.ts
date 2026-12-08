// Cognitive complexity after SonarSource's definition: +1 for each break in linear flow, plus
// the current nesting for structures that nest. Nested functions are measured on their own.
import { children, isFunction, LOOP_TYPES, type Node } from "./ast.ts";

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

/** One walk over a function body, adding up the points as it goes. */
class CognitiveWalk {
	total = 0;
	private readonly body: Node;

	constructor(body: Node) {
		this.body = body;
	}

	walk(node: Node, nesting: number): void {
		if (node !== this.body && isFunction(node)) return;
		if (node.type === "IfStatement") this.ifStatement(node, nesting);
		else if (node.type === "LogicalExpression") this.logical(node, nesting);
		else if (NESTING_STRUCTURES.has(node.type)) this.structure(node, nesting);
		else this.other(node, nesting);
	}

	private ifStatement(node: Node, nesting: number): void {
		this.total += 1 + nesting;
		this.branches(node, nesting);
	}

	/** The test and consequent of an `if`, then whatever follows `else`. */
	private branches(node: Node, nesting: number): void {
		this.walk(node.test as Node, nesting);
		this.walk(node.consequent as Node, nesting + 1);
		const alternate = node.alternate as Node | null;
		if (!alternate) return;
		this.total += 1;
		if (alternate.type === "IfStatement") this.branches(alternate, nesting);
		else this.walk(alternate, nesting + 1);
	}

	private logical(node: Node, nesting: number): void {
		this.total += logicalSequences(node);
		for (const operand of logicalOperands(node)) this.walk(operand, nesting);
	}

	private structure(node: Node, nesting: number): void {
		this.total += 1 + nesting;
		for (const child of children(node)) this.walk(child, nesting + 1);
	}

	private other(node: Node, nesting: number): void {
		this.total += Number(isLabelledJump(node));
		for (const child of children(node)) this.walk(child, nesting);
	}
}

export function cognitiveComplexity(body: Node): number {
	const walk = new CognitiveWalk(body);
	walk.walk(body, 0);
	return walk.total;
}
