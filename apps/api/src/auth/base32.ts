// RFC 4648 base32, the encoding authenticator apps expect for a TOTP secret.
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

interface Regroup {
	values: Iterable<number>;
	/** Bits in each input value. */
	from: number;
	/** Bits in each output value. */
	to: number;
	/** Emit a final, zero-padded value for leftover bits. Encoding needs it; decoding drops them. */
	padRemainder: boolean;
}

/** Re-cuts a stream of `from`-bit values into `to`-bit values; the two directions share it. */
function regroup({ values, from, to, padRemainder }: Regroup): number[] {
	const out: number[] = [];
	const mask = (1 << to) - 1;
	let bits = 0;
	let acc = 0;
	for (const value of values) {
		acc = (acc << from) | value;
		bits += from;
		while (bits >= to) {
			out.push((acc >>> (bits - to)) & mask);
			bits -= to;
		}
	}
	if (padRemainder && bits > 0) out.push((acc << (to - bits)) & mask);
	return out;
}

export function base32Encode(bytes: Buffer): string {
	const symbols = regroup({ values: bytes, from: 8, to: 5, padRemainder: true });
	return symbols.map((symbol) => ALPHABET[symbol]).join("");
}

export function base32Decode(text: string): Buffer {
	const indexes = [...text.replace(/=+$/, "")].map((char) => {
		const index = ALPHABET.indexOf(char);
		if (index < 0) throw new Error("invalid base32 character");
		return index;
	});
	return Buffer.from(regroup({ values: indexes, from: 5, to: 8, padRemainder: false }));
}
