import { timingSafeEqual } from "node:crypto";
import { CSRF_HEADER } from "@factory/contracts";
import type { FastifyInstance } from "fastify";
import { type Authenticate, CsrfError, UnauthenticatedError } from "./types.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Default-deny: every route requires a caller unless its config says `public: true`.
 * A forgotten annotation therefore fails closed instead of exposing a route.
 * Unknown paths get 401 too, so an anonymous caller cannot map the API.
 */
export function installAuthGuard(app: FastifyInstance, authenticate: Authenticate): void {
	app.decorateRequest("auth", null);
	app.addHook("onRequest", async (request) => {
		if (request.routeOptions.config.public) return;
		const auth = await authenticate(request);
		if (!auth) throw new UnauthenticatedError();
		// Only cookies are sent without the caller's say-so, so only sessions need the token.
		if (auth.credential.kind === "session" && !SAFE_METHODS.has(request.method)) {
			if (!csrfTokenMatches(auth.credential.csrfToken, request.headers[CSRF_HEADER])) {
				throw new CsrfError();
			}
		}
		request.auth = auth;
	});
}

/** Constant-time, so the check does not leak how much of the token matched. */
function csrfTokenMatches(expected: string, given: string | string[] | undefined): boolean {
	if (typeof given !== "string") return false;
	const a = Buffer.from(expected);
	const b = Buffer.from(given);
	return a.length === b.length && timingSafeEqual(a, b);
}
