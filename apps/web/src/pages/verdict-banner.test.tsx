import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isAgainstVerdict, VerdictBanner } from "./VerdictBanner.tsx";

const banner = (verdict: "pursue" | "park" | "drop") =>
	renderToStaticMarkup(<VerdictBanner front={{ verdict, score: 42 }} />);

describe("VerdictBanner (#122)", () => {
	it("shows the verdict and score, with no warning for pursue", () => {
		const out = banner("pursue");
		expect(out).toContain("Verdict: pursue");
		expect(out).toContain("Score: 42");
		expect(out).not.toContain("against this verdict");
	});

	it.each(["park", "drop"] as const)("says approving a %s verdict needs a reason", (verdict) => {
		expect(banner(verdict)).toContain("approving goes against this verdict");
	});

	it("shows nothing until there is an assessment", () => {
		expect(renderToStaticMarkup(<VerdictBanner front={null} />)).toBe("");
	});

	it("treats only park and drop as against the verdict", () => {
		expect(isAgainstVerdict(null)).toBe(false);
		expect(isAgainstVerdict({ verdict: "pursue", score: 90 })).toBe(false);
		expect(isAgainstVerdict({ verdict: "drop", score: 5 })).toBe(true);
	});
});
