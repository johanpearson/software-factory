import { describe, expect, it } from "vitest";
import { parseAssessmentFrontMatter } from "../src/index.ts";

const doc = (front: string) => `---\n${front}\n---\n\n# Assessment\n`;

describe("parseAssessmentFrontMatter", () => {
	it("reads verdict and score", () => {
		expect(parseAssessmentFrontMatter(doc("verdict: pursue\nscore: 72"))).toEqual({
			ok: true,
			value: { verdict: "pursue", score: 72 },
		});
	});

	it.each([
		["no front matter", "# Assessment\n"],
		["an unknown verdict", doc("verdict: maybe\nscore: 50")],
		["a score above 100", doc("verdict: park\nscore: 101")],
		["a fractional score", doc("verdict: park\nscore: 5.5")],
		["a missing score", doc("verdict: drop")],
		["an extra key", doc("verdict: drop\nscore: 1\nowner: me")],
		["a repeated key", doc("verdict: drop\nverdict: pursue\nscore: 1")],
		["an unclosed block", "---\nverdict: drop\nscore: 1\n# Assessment"],
	])("rejects %s with a reason", (_name, text) => {
		const result = parseAssessmentFrontMatter(text);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
	});

	it("accepts quoted values and Windows line endings", () => {
		const text = doc('verdict: "park"\nscore: 0').replaceAll("\n", "\r\n");
		expect(parseAssessmentFrontMatter(text)).toMatchObject({ ok: true });
	});
});
