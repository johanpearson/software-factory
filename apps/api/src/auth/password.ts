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
const maxmemFor = ({ N, r }: { N: number; r: number }) => 128 * N * r * 2;

/** Stored form: `scrypt$N$r$p$<salt b64url>$<hash b64url>`. Parameters travel with the hash. */
export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	const key = await scryptAsync(password, salt, KEY_LENGTH, {
		...PARAMS,
		maxmem: maxmemFor(PARAMS),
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
export function isPasswordHash(stored: unknown): boolean {
	return typeof stored === "string" && STORED.test(stored);
}

export async function verifyPassword(attempt: {
	password: string;
	stored: string;
}): Promise<boolean> {
	const { password, stored } = attempt;
	const match = STORED.exec(stored);
	if (!match) return false;
	const [, n, r, p, salt, hash] = match;
	const expected = Buffer.from(hash ?? "", "base64url");
	const params = { N: Number(n), r: Number(r), p: Number(p) };
	const key = await scryptAsync(password, Buffer.from(salt ?? "", "base64url"), expected.length, {
		...params,
		maxmem: maxmemFor(params),
	});
	return key.length === expected.length && timingSafeEqual(key, expected);
}
