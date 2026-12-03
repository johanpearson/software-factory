import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// RFC 6238 with the defaults every authenticator app supports: SHA-1, 6 digits, 30 s steps.
// Written against node:crypto instead of a dependency: it is ~30 lines and the RFC test
// vectors pin it down.
const STEP_SECONDS = 30;
const DIGITS = 6;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateTotpSecret(): string {
	return base32Encode(randomBytes(20));
}

export function isTotpSecret(value: string): boolean {
	return /^[A-Z2-7]{16,}$/.test(value);
}

export function otpauthUri(secret: string, account: string, issuer: string): string {
	const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
	return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
}

export function timeStep(nowMs: number): number {
	return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

export function totpCode(secret: string, step: number): string {
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(step));
	const mac = createHmac("sha1", base32Decode(secret)).update(counter).digest();
	const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
	const binary = mac.readUInt32BE(offset) & 0x7fffffff;
	return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
}

/**
 * Returns the matching time step, or null. Accepts one step either side for clock drift.
 * The caller rejects a step that was already used, so a captured code cannot be replayed.
 */
export function verifyTotp(secret: string, code: string, nowMs: number): number | null {
	const current = timeStep(nowMs);
	const given = Buffer.from(code);
	let matched: number | null = null;
	// No early exit: every candidate is compared, so timing does not reveal which step hit.
	for (const step of [current - 1, current, current + 1]) {
		const candidate = Buffer.from(totpCode(secret, step));
		if (candidate.length === given.length && timingSafeEqual(candidate, given)) matched = step;
	}
	return matched;
}

function base32Encode(bytes: Buffer): string {
	let bits = 0;
	let value = 0;
	let out = "";
	for (const byte of bytes) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += BASE32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
	return out;
}

function base32Decode(text: string): Buffer {
	let bits = 0;
	let value = 0;
	const out: number[] = [];
	for (const char of text.replace(/=+$/, "")) {
		const index = BASE32.indexOf(char);
		if (index < 0) throw new Error("invalid base32 character");
		value = (value << 5) | index;
		bits += 5;
		if (bits >= 8) {
			out.push((value >>> (bits - 8)) & 0xff);
			bits -= 8;
		}
	}
	return Buffer.from(out);
}
