export type Route =
	| { kind: "overview" }
	| { kind: "runs" }
	| { kind: "run"; id: string }
	| { kind: "ideas" }
	| { kind: "idea"; id: string }
	| { kind: "products" }
	| { kind: "product"; id: string }
	| { kind: "approvals" }
	| { kind: "usage" }
	| { kind: "cost" }
	| { kind: "workflows" }
	| { kind: "settings" }
	| { kind: "not_found" };

const NOT_FOUND: Route = { kind: "not_found" };

// Maps, not objects: a path segment such as "constructor" must not find an inherited member.
const PAGES = new Map<string, Route>([
	["overview", { kind: "overview" }],
	["runs", { kind: "runs" }],
	["ideas", { kind: "ideas" }],
	["products", { kind: "products" }],
	["approvals", { kind: "approvals" }],
	["usage", { kind: "usage" }],
	["cost", { kind: "cost" }],
	["workflows", { kind: "workflows" }],
	["settings", { kind: "settings" }],
]);
/** Sections whose second path segment is the id of one item. */
const ITEMS = new Map<string, "run" | "idea" | "product">([
	["runs", "run"],
	["ideas", "idea"],
	["products", "product"],
]);

/** Hash routing: no server rewrite rules, and nothing here ever reaches the API. */
export function parseRoute(hash: string): Route {
	const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
	const [section = "", id] = parts;
	if (parts.length === 0) return { kind: "overview" };
	if (parts.length === 1) return PAGES.get(section) ?? NOT_FOUND;
	if (parts.length !== 2 || !id) return NOT_FOUND;
	const kind = ITEMS.get(section);
	return kind ? { kind, id } : NOT_FOUND;
}
