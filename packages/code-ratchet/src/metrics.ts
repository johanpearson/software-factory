// The measurements `analyse` produces for one file, and the function record it builds them from.
import type { AssertionBlock } from "./assertions.ts";
import type { Node } from "./ast.ts";
import type { ConditionInfo } from "./complexity.ts";

/** Converts a character offset in the source to a 1-based line number. */
export type LineOf = (offset: number) => number;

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
	 * in; for any other function, its own.
	 */
	cyclomaticTotal: number;
	/** Nested inside a named function, which carries its complexity. */
	insideNamed: boolean;
	/** Deepest nesting of control structures; `else if` does not add a level. */
	maxNesting: number;
	/** Top-level statements of the body that nest control structures two or more deep. */
	nestedBlocks: number;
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

/** A function found in the file, before callers are counted across the file. */
export interface Found {
	node: Node;
	/** The name other code can use it by; undefined for a callback. */
	ownName: string | undefined;
	/** Names its own body reads, nested functions left out. */
	uses: Set<string>;
	metrics: Omit<FunctionMetrics, "callers">;
}
