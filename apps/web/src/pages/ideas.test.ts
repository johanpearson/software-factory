import { describe, expect, it } from "vitest";
import { parseTags } from "./CaptureForm.tsx";

describe("parseTags", () => {
	it("splits on commas, trims and drops empties", () => {
		expect(parseTags(" dev, tools ,, ")).toEqual(["dev", "tools"]);
		expect(parseTags("")).toEqual([]);
	});
});
