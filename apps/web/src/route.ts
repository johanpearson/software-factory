import { useSyncExternalStore } from "react";

export type Route =
	| { kind: "overview" }
	| { kind: "runs" }
	| { kind: "run"; id: string }
	| { kind: "ideas" }
	| { kind: "idea"; id: string }
	| { kind: "approvals" }
	| { kind: "usage" }
	| { kind: "not_found" };

/** Hash routing: no server rewrite rules, and nothing here ever reaches the API. */
export function parseRoute(hash: string): Route {
	const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
	const [first, second] = parts;
	if (parts.length === 0 || (first === "overview" && parts.length === 1)) {
		return { kind: "overview" };
	}
	if (first === "runs" && parts.length === 1) return { kind: "runs" };
	if (first === "runs" && second && parts.length === 2) return { kind: "run", id: second };
	if (first === "ideas" && parts.length === 1) return { kind: "ideas" };
	if (first === "ideas" && second && parts.length === 2) return { kind: "idea", id: second };
	if (first === "approvals" && parts.length === 1) return { kind: "approvals" };
	if (first === "usage" && parts.length === 1) return { kind: "usage" };
	return { kind: "not_found" };
}

const subscribe = (notify: () => void) => {
	window.addEventListener("hashchange", notify);
	return () => window.removeEventListener("hashchange", notify);
};

export function useHash(): string {
	return useSyncExternalStore(subscribe, () => window.location.hash);
}
