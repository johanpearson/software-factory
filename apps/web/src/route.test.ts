import { describe, expect, it } from "vitest";
import { parseRoute } from "./route.ts";

describe("parseRoute", () => {
	it("defaults to the overview", () => {
		expect(parseRoute("")).toEqual({ kind: "overview" });
		expect(parseRoute("#/")).toEqual({ kind: "overview" });
		expect(parseRoute("#/overview")).toEqual({ kind: "overview" });
	});

	it("reads the run list, a run id, the inbox and usage", () => {
		expect(parseRoute("#/runs")).toEqual({ kind: "runs" });
		expect(parseRoute("#/runs/abc")).toEqual({ kind: "run", id: "abc" });
		expect(parseRoute("#/approvals")).toEqual({ kind: "approvals" });
		expect(parseRoute("#/usage")).toEqual({ kind: "usage" });
	});

	it("reads the idea list and one idea", () => {
		expect(parseRoute("#/ideas")).toEqual({ kind: "ideas" });
		expect(parseRoute("#/ideas/abc")).toEqual({ kind: "idea", id: "abc" });
		expect(parseRoute("#/ideas/abc/extra")).toEqual({ kind: "not_found" });
	});

	it("does not guess at anything else", () => {
		expect(parseRoute("#/runs/abc/extra")).toEqual({ kind: "not_found" });
		expect(parseRoute("#/nope")).toEqual({ kind: "not_found" });
	});
});
