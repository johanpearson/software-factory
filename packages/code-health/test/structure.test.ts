import { describe, expect, it } from "vitest";
import { analyse } from "../src/analyse.ts";

describe("callers", () => {
	it("counts the other functions that use a function by name, including this.method()", () => {
		const { functions } = analyse(
			"x.ts",
			`function helper() {}
			function a() { helper(); }
			function b() { return [1].map(helper); }
			class C { m() { this.n(); } n() { return other.helper; } }`,
		);
		const callers = Object.fromEntries(functions.map((f) => [f.name, f.callers]));
		expect(callers).toEqual({ helper: 2, a: 0, b: 0, m: 0, n: 1 });
	});
});

describe("cohesion (LCOM4)", () => {
	it.each([
		[
			"functions sharing module state",
			"const max = 3; function a() { return max; } function b() { return max; }",
			1,
		],
		["a function calling another", "function a() { return b(); } function b() {}", 1],
		["unrelated functions", "function a() {} const b = () => 1;", 2],
		["functions joined by top-level code", "function a() {} function b() {} a(); b();", 1],
		[
			"imports and types, which do not link",
			'import { x } from "y"; type T = 1; function a(t: T) { return x; } function b(t: T) { return x; }',
			2,
		],
		[
			"property names, which do not link",
			"const id = 1; function a(o) { return o.id; } function b() { return { id: 2 }; }",
			2,
		],
		["a class, counted as one unit", "class A { m() { return 1; } n() { return 2; } }", 1],
		["only types", "export interface A { a: string }", 0],
	])("groups %s", (_, source, groups) => {
		expect(analyse("x.ts", source).cohesion).toBe(groups);
	});
});

describe("duplicated code", () => {
	const twin = (name: string, value: string) =>
		`function ${name}(items) { const out = []; for (const i of items) out.push(i.size * ${value}); return out; }`;

	it("finds a function that repeats another with only names and literals changed", () => {
		const { duplicates } = analyse("x.ts", `${twin("a", "2")}\n${twin("b", "'x'")}`);
		expect(duplicates).toEqual([
			{ name: "b", line: 2, lines: 1, nodes: expect.any(Number), original: { name: "a", line: 1 } },
		]);
	});

	it("keeps property names: reading another property is different code", () => {
		const other = twin("b", "2").replace("i.size", "i.count");
		expect(analyse("x.ts", `${twin("a", "2")}\n${other}`).duplicates).toEqual([]);
	});

	it("reports a copied function once, not again for each callback inside it", () => {
		const outer = (name: string) => `function ${name}(xs) { return xs.map((x) => x + 1); }`;
		const { duplicates } = analyse("x.ts", `${outer("a")}\n${outer("b")}`);
		expect(duplicates.map((d) => d.name)).toEqual(["b"]);
	});
});

describe("duplicated assertion blocks", () => {
	it.each([
		["with only literals changed", "expect(a).toBe(1); expect(b).toBe(2);", 2],
		["not when they check other values", "expect(c).toBe(1); expect(d).toBe(2);", undefined],
	])("marks a block that repeats an earlier one %s", (_, second, copyOf) => {
		const { assertionBlocks } = analyse(
			"x.test.ts",
			`it("one", () => {\n\texpect(a).toBe(3); expect(b).toBe(4);\n});\nit("two", () => {\n\t${second}\n});`,
		);
		expect(assertionBlocks[1]?.copyOf).toBe(copyOf);
	});
});

describe("cyclomatic complexity with nested functions", () => {
	it("folds closures into the outermost named function, but not tests into describe", () => {
		const { functions } = analyse(
			"x.ts",
			`function outer(a) { if (a) {} const inner = (b) => { if (b) {} while (b) {} }; return inner; }
			describe("x", () => { if (a) {} it("y", () => { if (b) {} }); });`,
		);
		const measured = functions.map((f) => [f.name, f.cyclomaticTotal, f.insideNamed]);
		expect(measured).toEqual([
			["outer", 4, false],
			["inner", 3, true],
			['describe("x")', 2, false],
			['describe("x") › it("y")', 2, false],
		]);
	});
});
