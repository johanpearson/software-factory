import { describe, expect, it } from "vitest";
import type { FileMetrics, FunctionMetrics } from "../src/analyse.ts";
import { LIMITS, scoreFile } from "../src/score.ts";

const clean: FunctionMetrics = {
	name: "f",
	line: 3,
	lines: 10,
	span: 10,
	named: true,
	params: 1,
	stringParams: 0,
	typedParams: 1,
	primitiveParams: 0,
	cognitive: 1,
	cyclomatic: 1,
	cyclomaticTotal: 1,
	insideNamed: false,
	maxNesting: 0,
	bumps: 0,
	conditions: [],
	callers: 0,
};

function file(fn: Partial<FunctionMetrics> = {}, rest: Partial<FileMetrics> = {}): FileMetrics {
	return {
		lines: 20,
		functions: [{ ...clean, ...fn }],
		namedFunctions: 1,
		cohesion: 1,
		duplicates: [],
		assertionBlocks: [],
		...rest,
	};
}

const rules = (metrics: FileMetrics, test = false) =>
	scoreFile(metrics, { test }).findings.map((f) => f.rule);

describe("scoreFile", () => {
	it("gives a clean file 10", () => {
		expect(scoreFile(file(), { test: false })).toEqual({ score: 10, findings: [] });
	});

	it("fires each function rule just past its limit, and not at it", () => {
		const cases: [Partial<FunctionMetrics>, string][] = [
			[{ cognitive: LIMITS.cognitive }, "complex-method"],
			[{ cyclomaticTotal: LIMITS.cyclomatic }, "cyclomatic-complexity"],
			[{ lines: LIMITS.functionLines }, "large-method"],
			[{ maxNesting: LIMITS.nesting }, "deep-nesting"],
			[{ params: LIMITS.params }, "excess-arguments"],
			[{ bumps: LIMITS.bumps }, "bumpy-road"],
		];
		for (const [atLimit, rule] of cases) {
			expect(rules(file(atLimit))).toEqual([]);
			const [key, value] = Object.entries(atLimit)[0] as [keyof FunctionMetrics, number];
			expect(rules(file({ [key]: value + 1 }))).toEqual([rule]);
		}
	});

	it("flags a named function that is long only with its nested functions, not a callback", () => {
		const factory = { lines: 10, span: LIMITS.functionSpan + 1 };
		expect(rules(file(factory))).toEqual(["large-method"]);
		expect(rules(file({ ...factory, span: LIMITS.functionSpan }))).toEqual([]);
		expect(rules(file({ ...factory, named: false }))).toEqual([]);
	});

	it("weighs a function over the heavy line limit more", () => {
		const long = scoreFile(file({ lines: LIMITS.functionLines + 1 }), { test: false });
		const veryLong = scoreFile(file({ lines: LIMITS.functionLinesHeavy + 1 }), { test: false });
		expect(veryLong.score).toBeLessThan(long.score);
	});

	it("flags conditions with too many logical operators, at their own line", () => {
		const findings = scoreFile(
			file({
				conditions: [
					{ line: 9, operators: LIMITS.conditionOperators },
					{ line: 4, operators: LIMITS.conditionOperators - 1 },
				],
			}),
			{ test: false },
		).findings;
		expect(findings.map((f) => [f.rule, f.line])).toEqual([["complex-conditional", 9]]);
	});

	it("flags a file whose parameters are mostly strings, not one function taking two ids", () => {
		expect(rules(file({ params: 2, stringParams: 2 }))).toEqual([]);
		const many = { ...clean, params: 3, stringParams: 2 };
		expect(rules({ ...file(), functions: [many, many, many] })).toEqual(["string-heavy-arguments"]);
	});

	it("flags a file where too many typed parameters are bare primitives", () => {
		const typed = (primitiveParams: number) => ({ ...clean, typedParams: 2, primitiveParams });
		expect(rules({ ...file(), functions: [typed(1), typed(1), typed(1), typed(1)] })).toEqual([
			"primitive-obsession",
		]);
		// Four of ten is the 40% limit itself, which passes.
		const tenParams = [typed(1), typed(1), typed(1), typed(1), typed(0)];
		expect(rules({ ...file(), functions: tenParams })).toEqual([]);
		// Below the minimum count, any share passes: one function taking three ids is fine.
		expect(rules(file({ typedParams: 3, primitiveParams: 3 }))).toEqual([]);
	});

	it("flags a file whose many functions are each moderately complex, but not either alone", () => {
		const branchy = (shape: { each: number; count: number }): Partial<FileMetrics> => ({
			functions: Array.from({ length: shape.count }, () => ({
				...clean,
				cyclomatic: shape.each,
				cyclomaticTotal: shape.each,
			})),
		});
		// 7 functions of 5: 28 branches, mean 5.
		expect(rules(file({}, branchy({ each: 5, count: 7 })))).toEqual(["overall-complexity"]);
		// 25 branches exactly is at the limit.
		expect(rules(file({}, branchy({ each: 6, count: 5 })))).toEqual([]);
		// Many branches, but a mean of 2: simple functions in a big file.
		expect(rules(file({}, branchy({ each: 2, count: 30 })))).toEqual([]);
		// A closure inside a named function is not counted twice.
		const closures = Array.from({ length: 7 }, () => ({ ...clean, cyclomaticTotal: 5 }));
		const nested = closures.map((fn) => ({ ...fn, insideNamed: true }));
		expect(rules(file({}, { functions: nested }))).toEqual([]);
	});

	it("flags large files and files with many functions", () => {
		expect(
			rules(file({}, { lines: LIMITS.fileLines + 1, namedFunctions: LIMITS.namedFunctions + 1 })),
		).toEqual(["large-file", "many-functions"]);
	});

	it("checks assertion blocks only in test files", () => {
		const metrics = file({}, { assertionBlocks: [{ line: 5, length: LIMITS.assertionBlock + 1 }] });
		expect(rules(metrics, false)).toEqual([]);
		expect(rules(metrics, true)).toEqual(["large-assertion-block"]);
	});

	it("flags a brain method only when it is long, complex, nested and used by others", () => {
		const brain: Partial<FunctionMetrics> = {
			lines: LIMITS.functionLines + 1,
			cognitive: LIMITS.cognitive + 1,
			maxNesting: LIMITS.nesting,
			callers: LIMITS.brainCallers,
		};
		expect(rules(file(brain))).toContain("brain-method");
		expect(rules(file({ ...brain, callers: LIMITS.brainCallers - 1 }))).not.toContain(
			"brain-method",
		);
		const large = { lines: LIMITS.fileLines + 1, namedFunctions: LIMITS.brainClassFunctions + 1 };
		expect(rules(file(brain, large))).toContain("brain-class");
		expect(rules(file({ ...brain, callers: 0 }, large))).not.toContain("brain-class");
	});

	it("flags a module whose functions form more than one group", () => {
		expect(rules(file({}, { cohesion: 1 }))).toEqual([]);
		expect(rules(file({}, { cohesion: 3 }))).toEqual(["low-cohesion"]);
	});

	it.each([
		["functions", "function", LIMITS.duplicateNodes],
		["blocks", "block", LIMITS.duplicateBlockNodes],
	] as const)("flags duplicated %s from a minimum size", (_, kind, min) => {
		const copy = { kind, name: "b", line: 7, lines: 4, original: { name: "a", line: 2 } };
		expect(rules(file({}, { duplicates: [{ ...copy, nodes: min - 1 }] }))).toEqual([]);
		const big = file({}, { duplicates: [{ ...copy, nodes: min }] });
		expect(scoreFile(big, { test: false }).findings).toMatchObject([
			{ rule: "duplicated-code", line: 7 },
		]);
	});

	it("flags repeated assertion blocks in tests from a minimum length", () => {
		const block = (length: number) => ({ line: 9, length, copyOf: 4 });
		const short = file({}, { assertionBlocks: [block(LIMITS.duplicateAssertions - 1)] });
		expect(rules(short, true)).toEqual([]);
		const long = file({}, { assertionBlocks: [block(LIMITS.duplicateAssertions)] });
		expect(rules(long, false)).toEqual([]);
		expect(rules(long, true)).toEqual(["duplicated-assertion-block"]);
	});

	it("never scores below 1, and a worse file always scores lower", () => {
		const bad = file({ cognitive: 200, cyclomatic: 200, lines: 2000, params: 20 }, { lines: 9000 });
		const worse = file(
			{ cognitive: 400, cyclomatic: 400, lines: 4000, params: 40 },
			{ lines: 18000 },
		);
		const badScore = scoreFile(bad, { test: false }).score;
		expect(badScore).toBeGreaterThanOrEqual(1);
		expect(scoreFile(worse, { test: false }).score).toBeLessThanOrEqual(badScore);
	});
});
