import type { Actor } from "@factory/engine";
import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * Who is calling and how they proved it. The credential kind matters for CSRF: only a
 * browser sends cookies on its own, so only session callers need the CSRF token. A bearer
 * token (worker, #10) is attached by the caller on purpose and cannot be forged cross-site.
 */
export interface Authenticated {
	actor: Actor;
	credential: { kind: "session"; sessionId: string; csrfToken: string } | { kind: "token" };
}

export type Authenticate = (request: FastifyRequest) => Promise<Authenticated | null>;

/**
 * The API depends on this seam, not on how credentials work, so worker tokens (#10) slot in
 * beside operator sessions and tests can substitute a trivial implementation.
 */
export interface AuthModule {
	authenticate: Authenticate;
	registerRoutes(app: FastifyInstance): void;
}

declare module "fastify" {
	interface FastifyRequest {
		/** Set by the global auth hook on every non-public route; null on public ones. */
		auth: Authenticated | null;
	}
	interface FastifyContextConfig {
		/** Opt out of authentication. Routes are protected unless they say otherwise. */
		public?: boolean;
	}
}

/** Common base so both failures can be told apart from other errors; each maps to its own status. */
export class AuthError extends Error {
	override name = "AuthError";
}

export class UnauthenticatedError extends AuthError {
	override name = "UnauthenticatedError";
}

export class CsrfError extends AuthError {
	override name = "CsrfError";
}
