import { z } from "zod";

export const LoginRequest = z.strictObject({
	password: z.string().min(1).max(1024),
	// Six digits from an authenticator app (RFC 6238).
	totpCode: z.string().regex(/^\d{6}$/),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

/**
 * What the dashboard needs to act as the operator. The session itself travels in an
 * HTTP-only cookie the browser script cannot read; the CSRF token is echoed in the
 * `x-csrf-token` header on every mutation.
 */
export const SessionView = z.object({
	actor: z.object({ type: z.literal("operator"), id: z.string() }),
	csrfToken: z.string(),
	expiresAt: z.iso.datetime(),
});
export type SessionView = z.infer<typeof SessionView>;

export const CSRF_HEADER = "x-csrf-token";
