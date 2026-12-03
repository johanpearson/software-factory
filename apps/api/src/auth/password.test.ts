import { describe, expect, it } from "vitest";
import { hashPassword, isPasswordHash, verifyPassword } from "./password.ts";

describe("password hashing", () => {
	it("verifies the right password and rejects others", async () => {
		const stored = await hashPassword("correct horse battery staple");
		expect(isPasswordHash(stored)).toBe(true);
		expect(stored).not.toContain("correct horse");
		expect(await verifyPassword("correct horse battery staple", stored)).toBe(true);
		expect(await verifyPassword("correct horse battery stapl", stored)).toBe(false);
	});

	it("salts: the same password hashes differently", async () => {
		expect(await hashPassword("same password, twice")).not.toBe(
			await hashPassword("same password, twice"),
		);
	});

	it("rejects a malformed stored value instead of throwing", async () => {
		expect(isPasswordHash("plaintext")).toBe(false);
		expect(await verifyPassword("anything", "plaintext")).toBe(false);
	});
});
