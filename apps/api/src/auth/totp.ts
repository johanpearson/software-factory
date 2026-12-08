import { createHmac, timingSafeEqual } from "node:crypto";
import { base32Decode } from "./base32.ts";

// RFC 6238 with the defaults every authenticator app supports: SHA-1, 6 digits, 30 s steps.
// Written against node:crypto instead of a dependency: it is ~30 lines and the RFC test
// vectors pin it down.
const STEP_SECONDS = 30;
const DIGITS = 6;

export function timeStep(at: Date): number {
	return Math.floor(at.getTime() / 1000 / STEP_SECONDS);
}

export function totpCode({ secret, step }: { secret: string; step: number }): string {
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
export function verifyTotp(attempt: { secret: string; code: string; at: Date }): number | null {
	const { secret, code, at } = attempt;
	const current = timeStep(at);
	const given = Buffer.from(code);
	let matched: number | null = null;
	// No early exit: every candidate is compared, so timing does not reveal which step hit.
	for (const step of [current - 1, current, current + 1]) {
		const candidate = Buffer.from(totpCode({ secret, step }));
		if (candidate.length === given.length && timingSafeEqual(candidate, given)) matched = step;
	}
	return matched;
}
