import { parseCookie, stringifySetCookie } from "cookie";
import type { FastifyRequest } from "fastify";

export const SESSION_COOKIE = "factory_session";

/** The `Set-Cookie` value for the session: HTTP-only, SameSite=Strict. An epoch expiry clears it. */
export function sessionCookie(value: string, expires: Date): string {
	return stringifySetCookie({
		name: SESSION_COOKIE,
		value,
		httpOnly: true,
		sameSite: "strict",
		path: "/",
		expires,
	});
}

/** The session token the request carries, or an empty string. */
export function cookieToken(request: FastifyRequest): string {
	return parseCookie(request.headers.cookie ?? "")[SESSION_COOKIE] ?? "";
}
