import { createHmac } from "node:crypto";

// Fixtures of apps/api/test/e2e-server.ts. Repeated here, not imported, so the web package
// never reaches into API internals.
export const PASSWORD = "e2e fixture passphrase";
const TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 6238, SHA-1, 6 digits, 30 s steps: what the API checks. */
export function currentTotp(now = Date.now()): string {
	let bits = 0;
	let value = 0;
	const key: number[] = [];
	for (const char of TOTP_SECRET) {
		value = (value << 5) | BASE32.indexOf(char);
		bits += 5;
		if (bits >= 8) {
			key.push((value >>> (bits - 8)) & 0xff);
			bits -= 8;
		}
	}
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
	const mac = createHmac("sha1", Buffer.from(key)).update(counter).digest();
	const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
	return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
