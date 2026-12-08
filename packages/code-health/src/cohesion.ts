// Low cohesion: LCOM4 over a module. The module's top-level functions and classes, and its
// top-level statements taken together, are linked when one uses another or when both use the
// same module-level variable. Each separate group counts; a cohesive module has one.
import { FUNCTION_TYPES, type Node, referencedNames } from "./ast.ts";

/** A top-level declaration: the names it binds and the code that runs for it. */
interface Member {
	names: [string, ...string[]];
	code: Node[];
	/** Functions, classes and top-level statements are counted; variables only link them. */
	counted: boolean;
}

/** All top-level statements that are not declarations act as one unit, like a `main`. */
const MODULE_BODY = "(module)";

/** Statements that bind no code: imports, re-exports, types and overload signatures. */
const NO_CODE = new Set([
	"ImportDeclaration",
	"ExportAllDeclaration",
	"TSTypeAliasDeclaration",
	"TSInterfaceDeclaration",
	"TSDeclareFunction",
	"TSModuleDeclaration",
	"EmptyStatement",
]);

/** The number of unrelated groups among a module's functions, classes and top-level code. */
export function cohesion(program: Node): number {
	const members = (program.body as Node[]).flatMap(membersOf);
	const known = new Set(members.flatMap((member) => member.names));
	const root = new Map<string, string>();
	const find = (name: string): string => {
		const up = root.get(name);
		if (up === undefined || up === name) return name;
		const top = find(up);
		root.set(name, top);
		return top;
	};
	for (const member of members) {
		const [first, ...aliases] = member.names;
		const used = member.code.flatMap((code) => [...referencedNames(code, { nested: true })]);
		for (const name of [...aliases, ...used]) {
			if (known.has(name)) root.set(find(name), find(first));
		}
	}
	return new Set(members.filter((m) => m.counted).map((m) => find(m.names[0]))).size;
}

function membersOf(statement: Node): Member[] {
	if (NO_CODE.has(statement.type)) return [];
	const declaration = statement.declaration as Node | null | undefined;
	if (statement.type === "ExportNamedDeclaration") return declaration ? membersOf(declaration) : [];
	if (statement.type === "ExportDefaultDeclaration" && declaration && idOf(declaration)) {
		return membersOf(declaration);
	}
	if (statement.type === "VariableDeclaration") {
		return (statement.declarations as Node[]).map(variableMember);
	}
	const id = idOf(statement);
	if (id)
		return [{ names: [id], code: [statement], counted: statement.type !== "TSEnumDeclaration" }];
	return [{ names: [MODULE_BODY], code: [statement], counted: true }];
}

function idOf(declaration: Node): string | undefined {
	const id = declaration.id as Node | null | undefined;
	return id?.type === "Identifier" ? (id.name as string) : undefined;
}

/** A function bound to a variable counts as a function; any other value is module state. */
function variableMember(declarator: Node): Member {
	const init = declarator.init as Node | null;
	const [first = MODULE_BODY, ...rest] = referencedNames(declarator.id as Node, { nested: true });
	return {
		names: [first, ...rest],
		code: init ? [init] : [],
		counted: init !== null && FUNCTION_TYPES.has(init.type),
	};
}
