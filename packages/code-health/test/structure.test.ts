import { describe, expect, it } from "vitest";
import { analyse } from "../src/analyse.ts";

type CloseSearch = { source: string; closeDuplicates: boolean };

function duplicatesOf(code: CloseSearch & { kind: "block" | "outline" }) {
	return analyse("x.ts", code.source, code).duplicates.filter((d) => d.kind === code.kind);
}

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
			{
				kind: "function",
				name: "b",
				line: 2,
				lines: 1,
				nodes: expect.any(Number),
				original: { name: "a", line: 1 },
			},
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

describe("duplicated blocks", () => {
	// Four statements of about 40 syntax-tree nodes, over the minimum block size.
	const steps = ({ row, value }: { row: string; value: string }) =>
		`const ${row} = await db.select({ id: t.id }).from(t).where(eq(t.id, ${value}));
		if (!${row}) throw new NotFoundError(${value});
		const owner = ${row}.ownerId;`;
	const blocks = (code: { source: string }) =>
		analyse("x.ts", code.source).duplicates.filter((d) => d.kind === "block");

	it("finds statements copied into another function, with only names and literals changed", () => {
		const source = `async function a(id) {
			log("a");
			${steps({ row: "row", value: "id" })}
			return owner;
		}
		async function b(key) {
			const started = Date.now();
			${steps({ row: "found", value: "key" })}
			return [owner, started];
		}`;
		expect(blocks({ source })).toEqual([
			{
				kind: "block",
				name: "b",
				line: 10,
				lines: 3,
				nodes: expect.any(Number),
				original: { name: "a", line: 3 },
			},
		]);
	});

	it("reports overlapping matches as one block, and keeps property names", () => {
		const twice = `${steps({ row: "row", value: "id" })}\n${steps({ row: "row", value: "id" }).replace("ownerId", "creatorId")}`;
		const source = `async function a(id) { ${twice} }\nasync function b(id) { f(); ${twice} }`;
		expect(blocks({ source }).map((d) => [d.name, d.lines])).toEqual([["b", 6]]);
		const changed = `async function a(id) { ${steps({ row: "row", value: "id" })} }
		async function b(id) { f(); ${steps({ row: "row", value: "id" }).replace("t.id }", "t.key }")} }`;
		expect(blocks({ source: changed })).toEqual([]);
	});

	it("ignores copies below the minimum size, and blocks inside a copied function", () => {
		const small = "function a() { const x = f(1); g(x); }\nfunction b() { const y = f(2); g(y); }";
		expect(blocks({ source: small })).toEqual([]);
		const whole = `async function a(id) { ${steps({ row: "row", value: "id" })} }\nasync function b(id) { ${steps({ row: "row", value: "id" })} }`;
		expect(analyse("x.ts", whole).duplicates.map((d) => d.kind)).toEqual(["function"]);
	});

	it("reports a copied block once, not again for a copied function inside it", () => {
		const helper = "const count = (xs) => xs.filter((x) => x.size > 2).map((x) => x.count + 1);";
		const source = `${steps({ row: "a", value: "id" })}\n${helper}
		log();
		${steps({ row: "b", value: "id" })}\n${helper.replace("count", "tally")}`;
		expect(analyse("x.ts", source).duplicates.map((d) => [d.kind, d.line])).toEqual([["block", 6]]);
	});
});

describe("close duplicate search for source files", () => {
	// Three statements. The third is changed in the near-copy, so only a near search matches them.
	const run = ({ name, last }: { name: string; last: string }) => `async function ${name}(id) {
		const row = await db.select({ id: t.id }).from(t).where(eq(t.id, id));
		if (!row) throw new NotFoundError(id);
		${last}
	}`;
	const near = `${run({ name: "a", last: "return row.ownerId;" })}
${run({ name: "b", last: "return [row.ownerId, row.name].join(',');" })}`;
	const blocks = (code: CloseSearch) => duplicatesOf({ kind: "block", ...code });

	it("finds a run of statements copied with one statement changed", () => {
		expect(blocks({ source: near, closeDuplicates: true }).map((d) => [d.name, d.line])).toEqual([
			["b", 7],
		]);
	});

	it("leaves near-copies and mid-sized blocks alone unless asked", () => {
		expect(blocks({ source: near, closeDuplicates: false })).toEqual([]);
	});

	it("finds a block between the two minimum sizes", () => {
		const shared = `const row = await db.select({ id: t.id }).from(t).where(eq(t.id, id));
			if (!row) throw new NotFoundError(id);`;
		const source = `async function a(id) { log(1); ${shared} return 1; }
		async function b(id) { audit(); ${shared} send(row); return 2; }`;
		expect(blocks({ source, closeDuplicates: false })).toEqual([]);
		expect(blocks({ source, closeDuplicates: true }).map((d) => d.name)).toEqual(["b"]);
	});
});

describe("import declarations in the block search", () => {
	// A list of plain imports has no logic to copy. It used to match itself shifted by a few
	// lines, so a file was penalised for how many modules it uses (#165).
	const imports = `import { LoginRequest, type SessionView } from "@factory/contracts";
import type { DbHandle } from "@factory/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { type CredentialPolicy, checkCredentials } from "./credentials.ts";
import { type ActiveSession, SessionStore } from "./sessions.ts";
import { LoginThrottle } from "./throttle.ts";
import { type Authenticate, type AuthModule, UnauthenticatedError } from "./types.ts";
export { SESSION_COOKIE } from "./session-cookie.ts";
export * from "./more.ts";`;
	const options = `export interface Options {
	handle: Pick<DbHandle, "db">;
	passwordHash: string;
	totpSecret: string;
	sessions?: SessionStore;
	throttle?: LoginThrottle;
	now?: () => number;
}`;
	const blocks = (source: string) => duplicatesOf({ kind: "block", source, closeDuplicates: true });

	it("does not report a list of imports and re-exports as a copy", () => {
		expect(
			blocks(`${imports}

${options}`),
		).toEqual([]);
	});

	it("still reports code copied after the imports", () => {
		const twin = (name: string) => `async function ${name}(id) {
			const row = await db.select({ id: t.id }).from(t).where(eq(t.id, id));
			if (!row) throw new NotFoundError(id);
			return row;
		}`;
		const source = `${imports}
${twin("a")}
${twin("b")}`;
		const copies = analyse("x.ts", source, { closeDuplicates: true }).duplicates;
		expect(copies.map((d) => d.name)).toEqual(["b"]);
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

describe("functions with the same outline", () => {
	// Ten lines each: a call with a callback, the way two command methods are alike but not equal.
	const method = (code: { name: string; fields: string }) => `	${code.name}(id, input, actor) {
		this.check(id);
		this.check(actor);
		this.log("start");
		this.log("more");
		this.log("again");
		return this.run(id, actor, () => ({
			id,
			${code.fields}
		}));
	}`;
	const pair = (fields: { second: string }) =>
		`class C {
${method({ name: "complete", fields: "outcome: input.outcome, output: input.output" })}
${method({ name: "fail", fields: fields.second })}
}`;
	const outlines = (code: CloseSearch) => duplicatesOf({ kind: "outline", ...code });

	it("finds methods of the same outline and size whose contents differ", () => {
		const source = pair({ second: "error: input.error, retryable: input.retryable ?? true" });
		expect(outlines({ source, closeDuplicates: true }).map((d) => d.name)).toEqual(["fail"]);
		expect(outlines({ source, closeDuplicates: false })).toEqual([]);
	});

	it("leaves alone functions of the same outline but a very different size", () => {
		const big = Array.from({ length: 12 }, (_, i) => `p${i}: input.p${i}`).join(", ");
		expect(outlines({ source: pair({ second: big }), closeDuplicates: true })).toEqual([]);
	});

	it("ignores functions under ten lines", () => {
		const short = ({ name }: { name: string }) =>
			`	${name}(id, input, actor) { return this.run(id, actor, () => ({ id })); }`;
		const source = `class C {
${short({ name: "a" })}
${short({ name: "b" })}
}`;
		expect(outlines({ source, closeDuplicates: true })).toEqual([]);
	});
});
