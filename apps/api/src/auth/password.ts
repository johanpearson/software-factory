import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt) as (
	password: string,
	salt: Buffer,
	keylen: number,
	options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

// OWASP's scrypt minimum (N=2^17, r=8, p=1) needs 128 MiB; the default maxmem is 32 MiB.
const PARAMS = { N: 2 ** 17, r: 8, p: 1 } as const;
const KEY_LENGTH = 32;
const maxmemFor = (n: number, r: number) => 128 * n * r * 2;

/** Stored form: `scrypt$N$r$p$<salt b64url>$<hash b64url>`. Parameters travel with the hash. */
export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	const key = await scryptAsync(password, salt, KEY_LENGTH, {
		...PARAMS,
		maxmem: maxmemFor(PARAMS.N, PARAMS.r),
	});
	return [
		"scrypt",
		PARAMS.N,
		PARAMS.r,
		PARAMS.p,
		salt.toString("base64url"),
		key.toString("base64url"),
	].join("$");
}

const STORED = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([\w-]+)\$([\w-]+)$/;

/** True when `stored` is a well-formed hash from {@link hashPassword}. Checked at startup. */
export function isPasswordHash(stored: string): boolean {
	return STORED.test(stored);
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
	const match = STORED.exec(stored);
	if (!match) return false;
	const [, n, r, p, salt, hash] = match;
	const expected = Buffer.from(hash ?? "", "base64url");
	const key = await scryptAsync(password, Buffer.from(salt ?? "", "base64url"), expected.length, {
		N: Number(n),
		r: Number(r),
		p: Number(p),
		maxmem: maxmemFor(Number(n), Number(r)),
	});
	return key.length === expected.length && timingSafeEqual(key, expected);
}
