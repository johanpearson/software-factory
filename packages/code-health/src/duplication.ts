// Duplicated code: pieces of a file with the same syntax tree once variable names or literal
// values are blanked out, so a copy that only renamed things or changed its values is still a
// copy. Property names are kept: reading `a.start` and `a.end` is different code.
import { isPropertyName, type Node, nodesIn } from "./ast.ts";

/** What to compare: functions are compared without names, assertions keep them. */
export interface Shape<T> {
	of: (item: T) => Node[];
	blank: "names-and-literals" | "literals";
}

export interface Copy<T> {
	copy: T;
	original: T;
	/** Syntax-tree nodes in the copy: a measure of size that ignores formatting. */
	nodes: number;
}

/** Each item with the same shape as an earlier item, paired with the first item of that shape. */
export function findCopies<T>(items: T[], shape: Shape<T>): Copy<T>[] {
	const firsts = new Map<string, T>();
	return items.flatMap((item) => {
		const { key, nodes } = fingerprint(shape.of(item), shape);
		const original = firsts.get(key);
		if (original === undefined) {
			firsts.set(key, item);
			return [];
		}
		return [{ copy: item, original, nodes }];
	});
}

const NAMES = new Set(["Identifier", "PrivateIdentifier"]);

/** The nodes' shape: their types, operators and the names not blanked. Never literal values. */
function fingerprint(roots: Node[], { blank }: Pick<Shape<unknown>, "blank">) {
	const parts: string[] = [];
	let nodes = 0;
	const keepsName = (isProperty: boolean) => isProperty || blank === "literals";
	const visit = (current: Node, isProperty: boolean): void => {
		nodes++;
		parts.push(current.type);
		if (typeof current.operator === "string") parts.push(current.operator);
		if (NAMES.has(current.type) && keepsName(isProperty)) {
			parts.push(current.name as string);
		}
		parts.push("(");
		for (const [key, value] of Object.entries(current)) {
			if (key === "parent") continue;
			for (const child of nodesIn(value)) visit(child, isPropertyName(current, key));
		}
		parts.push(")");
	};
	for (const root of roots) visit(root, false);
	return { key: parts.join(" "), nodes };
}
