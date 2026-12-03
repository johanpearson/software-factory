import { describe, expect, it } from "vitest";
import { parseRoute } from "./route.ts";

describe("parseRoute", () => {
	it("defaults to the run list", () => {
		expect(parseRoute("")).toEqual({ kind: "runs" });
		expect(parseRoute("#/")).toEqual({ kind: "runs" });
		expect(parseRoute("#/runs")).toEqual({ kind: "runs" });
	});

	it("reads a run id and the inbox", () => {
		expect(parseRoute("#/runs/abc")).toEqual({ kind: "run", id: "abc" });
		expect(parseRoute("#/approvals")).toEqual({ kind: "approvals" });
	});

	it("does not guess at anything else", () => {
		expect(parseRoute("#/runs/abc/extra")).toEqual({ kind: "not_found" });
		expect(parseRoute("#/nope")).toEqual({ kind: "not_found" });
	});
});
