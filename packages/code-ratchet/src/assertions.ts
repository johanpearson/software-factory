// Assertion blocks in tests: runs of consecutive `expect(...)` statements, and which of them
// repeat an earlier block with only literal values changed.
import { children, type Node } from "./ast.ts";
import { findCopies } from "./duplication.ts";

export interface AssertionBlock {
	line: number;
	length: number;
	/** The line of an earlier block with the same assertions, if this one repeats it. */
	copyOf?: number;
}

export function findAssertionBlocks(
	program: Node,
	lineOf: (offset: number) => number,
): AssertionBlock[] {
	const runs = assertionRuns(program).map((statements) => ({
		statements,
		block: { line: lineOf(statements[0]?.start ?? 0), length: statements.length } as AssertionBlock,
	}));
	const shape = { of: (run: (typeof runs)[number]) => run.statements, blank: "literals" } as const;
	for (const { copy, original } of findCopies(runs, shape)) {
		copy.block.copyOf = original.block.line;
	}
	return runs.map((run) => run.block);
}

function assertionRuns(program: Node): Node[][] {
	const runs: Node[][] = [];
	const visit = (node: Node): void => {
		const statements =
			node.type === "BlockStatement" || node.type === "Program" ? (node.body as Node[]) : [];
		let run: Node[] = [];
		for (const statement of [...statements, undefined]) {
			if (statement && isAssertion(statement)) {
				run.push(statement);
				continue;
			}
			if (run.length > 1) runs.push(run);
			run = [];
		}
		for (const child of children(node)) visit(child);
	};
	visit(program);
	return runs;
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
