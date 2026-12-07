// Scores a file's metrics from 10 down to 1. Each rule that fires adds a weighted penalty, and
// the score is 1 + 9·e^(−total/12): a small total comes off almost one for one, and a large one
// approaches 1 without going below it, so a very bad file still shows progress as it improves.
// The weights are our own, calibrated against CodeScene readings (ADR 0011); they do not
// reproduce CodeScene's model.
import type { FileMetrics, FunctionMetrics } from "./analyse.ts";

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

/** Larger means penalties bite closer to one for one for longer before the curve flattens. */
const SATURATION = 12;

export const LIMITS = {
	cognitive: 15,
	cyclomatic: 10,
	functionLines: 50,
	functionLinesHeavy: 80,
	nesting: 3,
	params: 4,
	bumps: 1,
	conditionOperators: 3,
	stringParamsMin: 6,
	stringShare: 0.5,
	fileLines: 400,
	namedFunctions: 30,
	assertionBlock: 6,
} as const;

/** Scores are compared at two decimals, so float noise never trips the ratchet. */
export function round(score: number): number {
	return Math.round(score * 100) / 100;
}

export function scoreFile(metrics: FileMetrics, options: { test: boolean }): FileScore {
	const findings = [
		...metrics.functions.flatMap(functionFindings),
		...fileFindings(metrics),
		...(options.test ? testFindings(metrics) : []),
	].sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
	const total = findings.reduce((sum, f) => sum + f.penalty, 0);
	return { score: round(1 + 9 * Math.exp(-total / SATURATION)), findings };
}

function functionFindings(fn: FunctionMetrics): Finding[] {
	const out: Finding[] = [];
	const at = (rule: string, penalty: number, message: string, line = fn.line) =>
		out.push({ rule, line, penalty, message: `${fn.name}: ${message}` });

	if (fn.cognitive > LIMITS.cognitive) {
		at(
			"complex-method",
			0.5 + 0.05 * (fn.cognitive - LIMITS.cognitive),
			`cognitive complexity ${fn.cognitive} (limit ${LIMITS.cognitive})`,
		);
	}
	if (fn.cyclomatic > LIMITS.cyclomatic) {
		at(
			"cyclomatic-complexity",
			0.3 + 0.03 * (fn.cyclomatic - LIMITS.cyclomatic),
			`cyclomatic complexity ${fn.cyclomatic} (limit ${LIMITS.cyclomatic})`,
		);
	}
	if (fn.lines > LIMITS.functionLinesHeavy) {
		at(
			"large-method",
			0.8 + 0.01 * (fn.lines - LIMITS.functionLinesHeavy),
			`${fn.lines} lines (limit ${LIMITS.functionLines}, heavier over ${LIMITS.functionLinesHeavy})`,
		);
	} else if (fn.lines > LIMITS.functionLines) {
		at("large-method", 0.3, `${fn.lines} lines (limit ${LIMITS.functionLines})`);
	}
	if (fn.maxNesting > LIMITS.nesting) {
		at(
			"deep-nesting",
			0.4 * (fn.maxNesting - LIMITS.nesting),
			`nested ${fn.maxNesting} deep (limit ${LIMITS.nesting})`,
		);
	}
	if (fn.params > LIMITS.params) {
		at(
			"excess-arguments",
			0.2 * (fn.params - LIMITS.params),
			`${fn.params} parameters (limit ${LIMITS.params})`,
		);
	}
	if (fn.bumps > LIMITS.bumps) {
		at(
			"bumpy-road",
			0.3 * (fn.bumps - LIMITS.bumps),
			`${fn.bumps} separate blocks nested two or more deep`,
		);
	}
	for (const condition of fn.conditions) {
		if (condition.operators >= LIMITS.conditionOperators) {
			at(
				"complex-conditional",
				0.2,
				`condition with ${condition.operators} logical operators (limit ${LIMITS.conditionOperators - 1})`,
				condition.line,
			);
		}
	}
	return out;
}

function fileFindings(metrics: FileMetrics): Finding[] {
	const out: Finding[] = [];
	if (metrics.lines > LIMITS.fileLines) {
		out.push({
			rule: "large-file",
			line: 1,
			penalty: 0.5 + 0.001 * (metrics.lines - LIMITS.fileLines),
			message: `${metrics.lines} lines (limit ${LIMITS.fileLines})`,
		});
	}
	if (metrics.namedFunctions > LIMITS.namedFunctions) {
		out.push({
			rule: "many-functions",
			line: 1,
			penalty: 0.5 + 0.01 * (metrics.namedFunctions - LIMITS.namedFunctions),
			message: `${metrics.namedFunctions} named functions (limit ${LIMITS.namedFunctions})`,
		});
	}
	// Across the file, not per function: one function taking two ids is normal; a module whose
	// interface is mostly strings is the smell.
	const params = metrics.functions.reduce((sum, fn) => sum + fn.params, 0);
	const strings = metrics.functions.reduce((sum, fn) => sum + fn.stringParams, 0);
	if (strings >= LIMITS.stringParamsMin && strings / params > LIMITS.stringShare) {
		out.push({
			rule: "string-heavy-arguments",
			line: 1,
			penalty: 0.5,
			message: `${strings} of ${params} function parameters are strings (limit ${LIMITS.stringShare * 100}%)`,
		});
	}
	return out;
}

function testFindings(metrics: FileMetrics): Finding[] {
	return metrics.assertionBlocks
		.filter((block) => block.length > LIMITS.assertionBlock)
		.map((block) => ({
			rule: "large-assertion-block",
			line: block.line,
			penalty: 0.2,
			message: `${block.length} consecutive assertions (limit ${LIMITS.assertionBlock})`,
		}));
}
