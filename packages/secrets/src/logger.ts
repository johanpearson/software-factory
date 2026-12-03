import { Writable } from "node:stream";
import pino, { type Logger } from "pino";
import type { Redactor } from "./redactor.ts";

export type { Logger } from "pino";

/**
 * A pino logger that masks secrets in the finished line, not in chosen fields. Path-based
 * redaction misses a secret inside an error message or a nested object; masking the output
 * does not.
 */
export function createLogger(options: {
	name: string;
	redactor: Redactor;
	level?: string;
	/** Field paths to drop outright, on top of value masking. */
	redact?: string[];
	/** Defaults to stdout; tests pass a collector. */
	destination?: NodeJS.WritableStream;
}): Logger {
	const target = options.destination ?? process.stdout;
	const masked = new Writable({
		write(chunk: Buffer | string, _encoding, done) {
			target.write(options.redactor.redact(chunk.toString()), done);
		},
	});
	return pino(
		{ name: options.name, level: options.level ?? "info", redact: options.redact },
		masked,
	);
}
