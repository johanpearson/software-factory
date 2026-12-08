// Names a function by where it is written: its own id, the key it is bound to, or the call it is
// passed to.
import type { Node } from "./ast.ts";

const NAMING_PARENTS: Record<string, string> = {
	MethodDefinition: "key",
	Property: "key",
	PropertyDefinition: "key",
	VariableDeclarator: "id",
};

export function functionName(
	node: Node,
	parent: Node | undefined,
): { text: string; named: boolean } {
	const id = node.id as Node | null | undefined;
	if (id?.type === "Identifier") return { text: id.name as string, named: true };
	const nameKey = parent ? NAMING_PARENTS[parent.type] : undefined;
	if (parent && nameKey) return { text: keyText(parent[nameKey] as Node), named: true };
	if (parent?.type === "CallExpression") return { text: callbackName(parent), named: false };
	return { text: "(anonymous)", named: false };
}

/** Test callbacks read best by their title: it("names the file", () => ...). */
function callbackName(call: Node): string {
	const callee = call.callee as Node;
	const target = callee.type === "MemberExpression" ? (callee.property as Node) : callee;
	const calleeText = keyText(target);
	const first = (call.arguments as Node[])[0];
	if (first?.type === "Literal" && typeof first.value === "string") {
		return `${calleeText}("${first.value}")`;
	}
	return `${calleeText}(callback)`;
}

function keyText(key: Node): string {
	if (key.type === "Identifier" || key.type === "PrivateIdentifier") return key.name as string;
	if (key.type === "Literal") return String(key.value);
	return "(expression)";
}
