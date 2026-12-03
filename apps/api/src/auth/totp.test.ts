import { describe, expect, it } from "vitest";
import { generateTotpSecret, isTotpSecret, timeStep, totpCode, verifyTotp } from "./totp.ts";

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

describe("totp", () => {
	it.each(RFC_VECTORS)("matches the RFC 6238 vector at t=%i", (seconds, code) => {
		expect(totpCode(RFC_SECRET, timeStep(seconds * 1000))).toBe(code);
	});

	it("returns the matched step and tolerates one step of clock drift", () => {
		const nowMs = 1_700_000_000_000;
		const step = timeStep(nowMs);
		expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), nowMs)).toBe(step);
		expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 1), nowMs)).toBe(step - 1);
		expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), nowMs)).toBe(step + 1);
		expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 2), nowMs)).toBeNull();
	});

	it("rejects a wrong code", () => {
		const nowMs = 1_700_000_000_000;
		const wrong = totpCode(RFC_SECRET, timeStep(nowMs)) === "000000" ? "000001" : "000000";
		expect(verifyTotp(RFC_SECRET, wrong, nowMs)).toBeNull();
	});

	it("generates secrets that pass its own format check", () => {
		const secret = generateTotpSecret();
		expect(isTotpSecret(secret)).toBe(true);
		expect(isTotpSecret("short")).toBe(false);
	});
});
