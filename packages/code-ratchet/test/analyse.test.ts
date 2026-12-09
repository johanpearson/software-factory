import { describe, expect, it } from "vitest";
import { analyse, type FunctionMetrics, ParseError } from "../src/analyse.ts";

function only(source: string): FunctionMetrics {
	const { functions } = analyse("x.ts", source);
	expect(functions).toHaveLength(1);
	return functions[0] as FunctionMetrics;
}

describe("cognitive complexity", () => {
	it("adds nesting for nested structures, but not for else-if chains", () => {
		const fn = only(`function f(a, b) {
			if (a) {            // +1
				for (const x of b) {  // +2 (nested once)
					if (x) {}           // +3 (nested twice)
				}
			} else if (b) {     // +1
			} else {}           // +1
		}`);
		expect(fn.cognitive).toBe(8);
	});

	it("counts each run of the same logical operator once", () => {
		expect(only("function f(a, b, c, d) { return a && b && c || d; }").cognitive).toBe(2);
		expect(only("function f(a, b) { return a ?? b; }").cognitive).toBe(1);
	});

	it("measures nested functions on their own", () => {
		const { functions } = analyse(
			"x.ts",
			"function outer(a) { if (a) {} const inner = () => { if (a) { if (a) {} } }; }",
		);
		expect(functions.map((f) => [f.name, f.cognitive])).toEqual([
			["outer", 1],
			["inner", 3],
		]);
	});
});

describe("cyclomatic complexity", () => {
	it("counts one path per branch point", () => {
		const fn = only(`function f(a, b) {
			if (a) {}
			while (b) {}
			switch (a) { case 1: break; case 2: break; default: }
			return a ? b : a || b;
		}`);
		// 1 + if + while + two cases + ternary + ||
		expect(fn.cyclomatic).toBe(7);
	});

	it("counts throw and each optional chain as a path, but not ??", () => {
		// 1 + if + ?. chain + throw
		expect(only("function f(a) { if (a?.b?.c) throw a; return a ?? 1; }").cyclomatic).toBe(4);
	});
});

describe("nesting and nested blocks", () => {
	it("reports the deepest nesting, with else-if at the level of its if", () => {
		const fn = only(`function f(a) {
			if (a) { if (a) {} } else if (a) { while (a) { if (a) {} } }
		}`);
		expect(fn.maxNesting).toBe(3);
	});

	it("counts top-level statements that nest two deep as nestedBlocks", () => {
		const fn = only(`function f(a) {
			if (a) { if (a) {} }
			const b = 1;
			for (;;) { while (a) {} }
			if (a) {}
		}`);
		expect(fn.nestedBlocks).toBe(2);
	});
});

describe("functions", () => {
	it("counts parameters, including typed, defaulted and constructor properties", () => {
		const fn = only(
			"class A { constructor(private a: string, b: string = 'x', c?: number, ...d: string[]) {} }",
		);
		expect(fn.params).toBe(4);
		expect(fn.stringParams).toBe(2);
		// `...d: string[]` is an array, not a bare primitive.
		expect(fn.typedParams).toBe(4);
		expect(fn.primitiveParams).toBe(3);
	});

	it("leaves the lines of nested functions out of the outer function's length", () => {
		const { functions } = analyse(
			"x.ts",
			["function outer() {", "\tconst inner = () => {", "\t\treturn 1;", "\t};", "}"].join("\n"),
		);
		expect(functions.map((f) => [f.name, f.lines])).toEqual([
			["outer", 2],
			["inner", 3],
		]);
	});

	it("names methods, variables and callbacks, and counts only the named ones", () => {
		const metrics = analyse(
			"x.test.ts",
			`class A { run() { this.tx(async () => {}); } }
			const go = function () {};
			it("works", () => {});`,
		);
		expect(metrics.functions.map((f) => f.name)).toEqual([
			"run",
			"run › tx(callback)",
			"go",
			'it("works")',
		]);
		expect(metrics.namedFunctions).toBe(2);
	});

	it("records the operator count of each branch condition", () => {
		const fn = only("function f(a, b, c, d) { if (a && b || c && d) {} return a && b; }");
		expect(fn.conditions).toEqual([{ line: 1, operators: 3 }]);
	});
});

describe("files", () => {
	it("counts lines, ignoring a final newline", () => {
		expect(analyse("x.ts", "const a = 1;\nconst b = 2;\n").lines).toBe(2);
	});

	it("finds runs of consecutive expect statements", () => {
		const { assertionBlocks } = analyse(
			"x.test.ts",
			`it("a", async () => {
				expect(1).toBe(1);
				await expect(p).resolves.toBe(1);
				expect.soft(2).toBe(2);
				const x = 1;
				expect(x).toBe(1);
			});`,
		);
		expect(assertionBlocks).toEqual([{ line: 2, length: 3 }]);
	});

	it("refuses a file it cannot parse, naming it", () => {
		expect(() => analyse("bad.ts", "function (")).toThrow(ParseError);
		expect(() => analyse("bad.ts", "function (")).toThrow(/bad\.ts/);
	});
});
