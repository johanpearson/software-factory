import { inspect } from "node:util";

const REDACTED = "[redacted]";

/**
 * A resolved secret. It is an opaque object, not a string, so the type checker rejects it
 * wherever a string is expected (a log call, a prompt, an error message, a worker payload).
 * If one slips through anyway, every way of printing it yields "[redacted]".
 * The value sits in a true private field: no enumerable property, nothing for a spread or a
 * structured clone to copy.
 */
export class Secret {
	readonly #value: string;

	constructor(value: string) {
		this.#value = value;
	}

	/** Package-internal: use `reveal`, which keeps every read greppable. */
	static read(secret: Secret): string {
		return secret.#value;
	}

	toString(): string {
		return REDACTED;
	}

	toJSON(): string {
		return REDACTED;
	}

	[inspect.custom](): string {
		return REDACTED;
	}
}

/**
 * The only way to read a secret. Call it at the last moment, at the edge that needs the
 * string (an HTTP header, a DB connection). Each call site is listed in the
 * `reveal-call-sites` test, so a new one gets a reviewer's eye.
 */
export function reveal(secret: Secret): string {
	return Secret.read(secret);
}
