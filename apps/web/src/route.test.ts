import { describe, expect, it } from "vitest";
import { parseRoute, type Route } from "./route.ts";

const cases: [hash: string, route: Route][] = [
	["", { kind: "overview" }],
	["#/", { kind: "overview" }],
	["#/overview", { kind: "overview" }],
	["#/runs", { kind: "runs" }],
	["#/runs/abc", { kind: "run", id: "abc" }],
	["#/approvals", { kind: "approvals" }],
	["#/usage", { kind: "usage" }],
	["#/cost", { kind: "cost" }],
	["#/workflows", { kind: "workflows" }],
	["#/settings", { kind: "settings" }],
	["#/ideas", { kind: "ideas" }],
	["#/ideas/abc", { kind: "idea", id: "abc" }],
	["#/products", { kind: "products" }],
	["#/products/abc", { kind: "product", id: "abc" }],
];

const notFound: string[] = [
	"#/ideas/abc/extra",
	"#/runs/abc/extra",
	"#/products/abc/extra",
	"#/overview/abc",
	"#/approvals/abc",
	"#/nope",
	"#/constructor",
	"#/constructor/abc",
];

describe("parseRoute", () => {
	it.each(cases)("reads %j", (hash, route) => {
		expect(parseRoute(hash)).toEqual(route);
	});

	it.each(notFound)("does not guess at %j", (hash) => {
		expect(parseRoute(hash)).toEqual({ kind: "not_found" });
	});
});
