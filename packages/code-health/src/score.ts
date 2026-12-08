// Scores a file's metrics from 10 down to 1. Each rule that fires adds a weighted penalty, and
// the score is 1 + 9·e^(−total/12): a small total comes off almost one for one, and a large one
// approaches 1 without going below it, so a very bad file still shows progress as it improves.
// Only a file with no findings scores 10, which is the threshold (ADR 0011); the weights decide
// which file to fix first, not whether it passes.
import type { Duplicate, FileMetrics, FunctionMetrics } from "./analyse.ts";
import { MIN_BLOCK_NODES, MIN_SOURCE_BLOCK_NODES } from "./duplication.ts";

export interface Finding {
	rule: string;
	line: number;
	message: string;
	penalty: number;
}

export interface FileScore {
	score: number;
	findings: Finding[];
}

/** Larger means penalties come off closer to one for one before the curve flattens. */
const SATURATION = 12;

export const LIMITS = {
	cognitive: 15,
	cyclomatic: 8,
	functionLines: 50,
	functionLinesHeavy: 80,
	/** A named function with its nested functions included, as CodeScene measures it. */
	functionSpan: 70,
	nesting: 3,
	params: 4,
	bumps: 1,
	conditionOperators: 2,
	stringParamsMin: 6,
	stringShare: 0.5,
	primitiveParamsMin: 4,
	primitiveShare: 0.4,
	fileLines: 400,
	namedFunctions: 30,
	assertionBlock: 6,
	brainCallers: 2,
	brainClassFunctions: 15,
	cohesionGroups: 1,
	/** A file's branches across all its functions, and the mean cyclomatic complexity per function. */
	overallPaths: 25,
	overallMean: 4,
	/** A copied function, in syntax-tree nodes. */
	duplicateNodes: 20,
	/** A copied block of statements, found from this size (duplication.ts). */
	duplicateBlockNodes: Math.min(MIN_BLOCK_NODES, MIN_SOURCE_BLOCK_NODES),
	duplicateAssertions: 3,
} as const;

/** A declared or named function that no named function encloses: CodeScene's unit of measure. */
function isOutermostNamed(fn: FunctionMetrics): boolean {
	return fn.named && !fn.insideNamed;
}

/** A large file with many functions, built around at least one brain method. */
function isBrainClass(metrics: FileMetrics): boolean {
	const large =
		metrics.lines > LIMITS.fileLines && metrics.namedFunctions > LIMITS.brainClassFunctions;
	return large && metrics.functions.some(isBrainMethod);
}

/**
 * Long, complex and deeply nested, and used by other functions in the file: the function the
 * module's behaviour hangs on, so every change goes through it.
 */
export function isBrainMethod(fn: FunctionMetrics): boolean {
	return (
		fn.lines > LIMITS.functionLines &&
		fn.cognitive > LIMITS.cognitive &&
		fn.maxNesting >= LIMITS.nesting &&
		fn.callers >= LIMITS.brainCallers
	);
}

/** What a rule reports; the caller adds the rule name and, by default, the line. */
type Hit = { penalty: number; message: string } | undefined;

const FUNCTION_RULES: Record<string, (fn: FunctionMetrics) => Hit> = {
	"complex-method": (fn) =>
		fn.cognitive > LIMITS.cognitive
			? {
					penalty: 0.5 + 0.05 * (fn.cognitive - LIMITS.cognitive),
					message: `cognitive complexity ${fn.cognitive} (limit ${LIMITS.cognitive})`,
				}
			: undefined,
	// A named function carries the complexity of the closures inside it, as in CodeScene, so the
	// closures are not scored again. Callbacks such as describe(...) count only their own.
	"cyclomatic-complexity": (fn) =>
		!fn.insideNamed && fn.cyclomaticTotal > LIMITS.cyclomatic
			? {
					penalty: 0.3 + 0.03 * (fn.cyclomaticTotal - LIMITS.cyclomatic),
					message: `cyclomatic complexity ${fn.cyclomaticTotal}${fn.cyclomaticTotal > fn.cyclomatic ? " with its nested functions" : ""} (limit ${LIMITS.cyclomatic})`,
				}
			: undefined,
	"large-method": (fn) => {
		if (fn.lines > LIMITS.functionLines) {
			const heavy = fn.lines > LIMITS.functionLinesHeavy;
			return {
				penalty: heavy ? 0.8 + 0.01 * (fn.lines - LIMITS.functionLinesHeavy) : 0.3,
				message: `${fn.lines} lines (limit ${LIMITS.functionLines}, heavier over ${LIMITS.functionLinesHeavy})`,
			};
		}
		// A factory made of small closures is still one long function to read. Callbacks such as
		// describe(...) are left out: their nested functions are the tests.
		if (isOutermostNamed(fn) && fn.span > LIMITS.functionSpan) {
			return {
				penalty: 0.3,
				message: `${fn.span} lines with its nested functions (limit ${LIMITS.functionSpan})`,
			};
		}
		return undefined;
	},
	"deep-nesting": (fn) =>
		fn.maxNesting > LIMITS.nesting
			? {
					penalty: 0.4 * (fn.maxNesting - LIMITS.nesting),
					message: `nested ${fn.maxNesting} deep (limit ${LIMITS.nesting})`,
				}
			: undefined,
	"excess-arguments": (fn) =>
		fn.params > LIMITS.params
			? {
					penalty: 0.2 * (fn.params - LIMITS.params),
					message: `${fn.params} parameters (limit ${LIMITS.params})`,
				}
			: undefined,
	"brain-method": (fn) =>
		isBrainMethod(fn)
			? {
					penalty: 1,
					message: `brain method: ${fn.lines} lines, cognitive complexity ${fn.cognitive}, nested ${fn.maxNesting} deep, used by ${fn.callers} other functions`,
				}
			: undefined,
	"bumpy-road": (fn) =>
		fn.bumps > LIMITS.bumps
			? {
					penalty: 0.3 * (fn.bumps - LIMITS.bumps),
					message: `${fn.bumps} separate blocks nested two or more deep`,
				}
			: undefined,
};

/**
 * The file's conditional logic as a whole: the extra paths in all its outermost functions, and
 * their mean cyclomatic complexity. A closure counts inside its enclosing named function.
 */
function overallComplexity(metrics: FileMetrics): { paths: number; mean: number } {
	const outer = metrics.functions.filter((fn) => !fn.insideNamed);
	const paths = outer.reduce((total, fn) => total + fn.cyclomaticTotal - 1, 0);
	return { paths, mean: outer.length === 0 ? 0 : paths / outer.length + 1 };
}

const FILE_RULES: Record<string, (metrics: FileMetrics) => Hit> = {
	// Many moderately complex functions add up to a file that is hard to change, though no single
	// function trips complex-method. Both limits must be passed, so a long file of simple
	// functions and a short one with a single branchy function are left to the other rules.
	"overall-complexity": (m) => {
		const { paths, mean } = overallComplexity(m);
		return paths > LIMITS.overallPaths && mean >= LIMITS.overallMean
			? {
					penalty: 0.5 + 0.02 * (paths - LIMITS.overallPaths),
					message: `${paths} branches across the file's functions, mean cyclomatic complexity ${mean.toFixed(1)} (limits ${LIMITS.overallPaths} and ${LIMITS.overallMean})`,
				}
			: undefined;
	},
	"large-file": (m) =>
		m.lines > LIMITS.fileLines
			? {
					penalty: 0.5 + 0.001 * (m.lines - LIMITS.fileLines),
					message: `${m.lines} lines (limit ${LIMITS.fileLines})`,
				}
			: undefined,
	"many-functions": (m) =>
		m.namedFunctions > LIMITS.namedFunctions
			? {
					penalty: 0.5 + 0.01 * (m.namedFunctions - LIMITS.namedFunctions),
					message: `${m.namedFunctions} named functions (limit ${LIMITS.namedFunctions})`,
				}
			: undefined,
	"brain-class": (m) =>
		isBrainClass(m)
			? {
					penalty: 1,
					message: `brain class: ${m.lines} lines and ${m.namedFunctions} named functions around a brain method`,
				}
			: undefined,
	"low-cohesion": (m) =>
		m.cohesion > LIMITS.cohesionGroups
			? {
					penalty: 0.2 * (m.cohesion - LIMITS.cohesionGroups),
					message: `${m.cohesion} unrelated groups of functions (LCOM4; limit ${LIMITS.cohesionGroups})`,
				}
			: undefined,
	// Across the file, not per function: one function taking two ids is normal; a module whose
	// interface is mostly strings is the smell.
	"string-heavy-arguments": (m) =>
		shareRule(
			{ count: sum(m, "stringParams"), of: sum(m, "params") },
			{
				min: LIMITS.stringParamsMin,
				share: LIMITS.stringShare,
				what: "function parameters are strings",
			},
		),
	// Counted against parameters with a written type, so inferred callback parameters do not
	// dilute it.
	"primitive-obsession": (m) =>
		shareRule(
			{ count: sum(m, "primitiveParams"), of: sum(m, "typedParams") },
			{
				min: LIMITS.primitiveParamsMin,
				share: LIMITS.primitiveShare,
				what: "typed parameters are bare string, number, boolean or bigint",
			},
		),
};

function sum(
	metrics: FileMetrics,
	key: "params" | "stringParams" | "typedParams" | "primitiveParams",
) {
	return metrics.functions.reduce((total, fn) => total + fn[key], 0);
}

function shareRule(
	{ count, of }: { count: number; of: number },
	limit: { min: number; share: number; what: string },
): Hit {
	if (count < limit.min || count / of <= limit.share) return undefined;
	return {
		penalty: 0.5,
		message: `${count} of ${of} ${limit.what} (limit ${limit.share * 100}%)`,
	};
}

/** Scores are compared at two decimals, so float noise never trips the ratchet. */
export function round(score: number): number {
	return Math.round(score * 100) / 100;
}

export function scoreFile(metrics: FileMetrics, options: { test: boolean }): FileScore {
	const findings = [
		...metrics.functions.flatMap(functionFindings),
		...collect(FILE_RULES, metrics, { line: 1, prefix: "" }),
		...duplicateFindings(metrics),
		...(options.test ? testFindings(metrics) : []),
	].sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
	const total = findings.reduce((sum, f) => sum + f.penalty, 0);
	return { score: round(1 + 9 * Math.exp(-total / SATURATION)), findings };
}

function collect<T>(
	rules: Record<string, (subject: T) => Hit>,
	subject: T,
	at: { line: number; prefix: string },
): Finding[] {
	return Object.entries(rules).flatMap(([rule, check]) => {
		const hit = check(subject);
		return hit
			? [{ rule, line: at.line, penalty: hit.penalty, message: `${at.prefix}${hit.message}` }]
			: [];
	});
}

function functionFindings(fn: FunctionMetrics): Finding[] {
	const conditions = fn.conditions
		.filter((c) => c.operators >= LIMITS.conditionOperators)
		.map((c) => ({
			rule: "complex-conditional",
			line: c.line,
			penalty: 0.2,
			message: `${fn.name}: condition with ${c.operators} logical operators (limit ${LIMITS.conditionOperators - 1})`,
		}));
	return [...collect(FUNCTION_RULES, fn, { line: fn.line, prefix: `${fn.name}: ` }), ...conditions];
}

function duplicateFindings(metrics: FileMetrics): Finding[] {
	return metrics.duplicates.filter(isLargeEnough).map((copy) => ({
		rule: "duplicated-code",
		line: copy.line,
		penalty: 0.4,
		message: describeCopy(copy),
	}));
}

function isLargeEnough(copy: Duplicate): boolean {
	const min = copy.kind === "block" ? LIMITS.duplicateBlockNodes : LIMITS.duplicateNodes;
	return copy.nodes >= min;
}

function describeCopy({ kind, name, lines, original }: Duplicate): string {
	const at = `${original.name} (line ${original.line})`;
	if (kind === "outline") return `${name} has the same outline and size as ${at}`;
	const what =
		kind === "function"
			? `${name} repeats ${at}`
			: `${name}: ${lines} line(s) repeat code in ${at}`;
	return `${what} with only names or values changed`;
}

function testFindings(metrics: FileMetrics): Finding[] {
	const large = metrics.assertionBlocks
		.filter((block) => block.length > LIMITS.assertionBlock)
		.map((block) => ({
			rule: "large-assertion-block",
			line: block.line,
			penalty: 0.2,
			message: `${block.length} consecutive assertions (limit ${LIMITS.assertionBlock})`,
		}));
	const repeated = metrics.assertionBlocks.flatMap(({ line, length, copyOf }) =>
		copyOf !== undefined && length >= LIMITS.duplicateAssertions
			? [
					{
						rule: "duplicated-assertion-block",
						line,
						penalty: 0.2,
						message: `${length} assertions that repeat the block at line ${copyOf} with only values changed`,
					},
				]
			: [],
	);
	return [...large, ...repeated];
}
