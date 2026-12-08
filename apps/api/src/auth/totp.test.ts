import { describe, expect, it } from "vitest";
import { timeStep, totpCode, verifyTotp } from "./totp.ts";

// RFC 6238 appendix B, SHA-1 seed "12345678901234567890" (base32 below). The RFC prints
// 8-digit codes; ours are the last six digits of the same values.
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const RFC_VECTORS: [seconds: number, code: string][] = [
	[59, "287082"],
	[1111111109, "081804"],
	[1111111111, "050471"],
	[1234567890, "005924"],
	[2000000000, "279037"],
];
const NOW = new Date(1_700_000_000_000);
const codeAt = (step: number) => totpCode({ secret: RFC_SECRET, step });
const verify = (code: string) => verifyTotp({ secret: RFC_SECRET, code, at: NOW });

describe("totp", () => {
	it.each(RFC_VECTORS)("matches the RFC 6238 vector at t=%i", (seconds, code) => {
		expect(codeAt(timeStep(new Date(seconds * 1000)))).toBe(code);
	});

	it("returns the matched step and tolerates one step of clock drift", () => {
		const step = timeStep(NOW);
		expect(verify(codeAt(step))).toBe(step);
		expect(verify(codeAt(step - 1))).toBe(step - 1);
		expect(verify(codeAt(step + 1))).toBe(step + 1);
		expect(verify(codeAt(step - 2))).toBeNull();
	});

	it("rejects a wrong code", () => {
		const wrong = codeAt(timeStep(NOW)) === "000000" ? "000001" : "000000";
		expect(verify(wrong)).toBeNull();
	});
});
