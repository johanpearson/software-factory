import { randomBytes } from "node:crypto";
import { base32Encode } from "./base32.ts";

const SECRET_BYTES = 20;

export function generateTotpSecret(): string {
	return base32Encode(randomBytes(SECRET_BYTES));
}

export function isTotpSecret(value: string): boolean {
	return /^[A-Z2-7]{16,}$/.test(value);
}

interface Account {
	secret: string;
	name: string;
	issuer: string;
}

export function otpauthUri(account: Account): string {
	// An authenticator app would accept a malformed secret and then show codes that never match.
	if (!isTotpSecret(account.secret)) throw new Error("not a base32 TOTP secret");
	const issuer = encodeURIComponent(account.issuer);
	const label = `${issuer}:${encodeURIComponent(account.name)}`;
	return `otpauth://totp/${label}?secret=${account.secret}&issuer=${issuer}`;
}

/** A new secret and the URI that adds it to an authenticator app. */
export function enrolTotp(account: Omit<Account, "secret">): { secret: string; uri: string } {
	const secret = generateTotpSecret();
	return { secret, uri: otpauthUri({ ...account, secret }) };
}
