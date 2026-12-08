import { describe, expect, it } from "vitest";
import { enrolTotp, generateTotpSecret, isTotpSecret, otpauthUri } from "./totp-enrolment.ts";

describe("totp enrolment", () => {
	it("generates secrets that pass its own format check", () => {
		expect(isTotpSecret(generateTotpSecret())).toBe(true);
		expect(isTotpSecret("short")).toBe(false);
	});

	it("builds a URI an authenticator app can scan", () => {
		const { secret, uri } = enrolTotp({ name: "operator", issuer: "software factory" });
		expect(uri).toBe(
			`otpauth://totp/software%20factory:operator?secret=${secret}&issuer=software%20factory`,
		);
	});

	it("refuses a URI for a malformed secret", () => {
		expect(() => otpauthUri({ secret: "not base32!", name: "a", issuer: "b" })).toThrow(
			"not a base32",
		);
	});
});
