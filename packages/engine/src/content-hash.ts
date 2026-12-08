import { createHash } from "node:crypto";

/** `sha256:` and the hex digest of the file's bytes: the form every artefact record uses. */
export const contentHashOf = (bytes: Uint8Array): string =>
	`sha256:${createHash("sha256").update(bytes).digest("hex")}`;
