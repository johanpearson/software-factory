export const MASK = "[REDACTED]";

/**
 * Below this length a value would also match ordinary words in log lines, so masking it would
 * mangle the logs while hiding little. The resolver refuses such values instead of ignoring them.
 */
export const MIN_SECRET_LENGTH = 8;

/**
 * Shapes of credentials we might meet without having configured them, for example one pasted
 * into an error message. Configured values are the main defence; these catch the rest.
 */
const TOKEN_PATTERNS: readonly RegExp[] = [
	/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, // GitHub classic and app tokens
	/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, // GitHub fine-grained tokens
	/\bsk-ant-[A-Za-z0-9_-]{16,}/g, // Anthropic keys and OAuth tokens
	/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
	/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
	/(?<=:\/\/[^\s/:@]+:)[^\s/@]+(?=@)/g, // password in a URL
];

export class Redactor {
	// Longest first, so a secret that contains another is masked whole.
	#values: string[] = [];

	/** Register a secret. Its JSON-escaped and URL-encoded forms are masked too. */
	add(value: string): void {
		if (value.length < MIN_SECRET_LENGTH) {
			throw new Error(`a secret must be at least ${MIN_SECRET_LENGTH} characters to be redactable`);
		}
		const forms = [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)];
		this.#values = [...new Set([...this.#values, ...forms])].sort((a, b) => b.length - a.length);
	}

	redact(text: string): string {
		let out = text;
		for (const value of this.#values) out = out.split(value).join(MASK);
		for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, MASK);
		return out;
	}
}
