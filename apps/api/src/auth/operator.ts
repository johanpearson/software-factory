import { LoginRequest, type SessionView } from "@factory/contracts";
import { auditEvent, type DbHandle } from "@factory/db";
import type { Actor } from "@factory/engine";
import { parseCookie, stringifySetCookie } from "cookie";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { verifyPassword } from "./password.ts";
import { type ActiveSession, SessionStore } from "./sessions.ts";
import { LoginThrottle } from "./throttle.ts";
import { verifyTotp } from "./totp.ts";
import { type Authenticate, type AuthModule, UnauthenticatedError } from "./types.ts";

export const SESSION_COOKIE = "factory_session";
const OPERATOR: Actor = { type: "operator", id: "operator" };
// Failed logins have no authenticated actor; the system records them.
const AUTH_SYSTEM: Actor = { type: "system", id: "auth" };

export interface OperatorAuthOptions {
	handle: Pick<DbHandle, "db">;
	passwordHash: string;
	totpSecret: string;
	sessions?: SessionStore;
	throttle?: LoginThrottle;
	now?: () => number;
}

/** Single-operator login: password + TOTP, then an HTTP-only SameSite=Strict session cookie. */
export function createOperatorAuth(options: OperatorAuthOptions): AuthModule {
	const { handle, passwordHash, totpSecret } = options;
	const sessions = options.sessions ?? new SessionStore();
	const throttle = options.throttle ?? new LoginThrottle();
	const now = options.now ?? Date.now;
	// A code is good once. In memory: a restart inside one 30 s step is not worth a table.
	let lastTotpStep = -1;

	const authenticate: Authenticate = async (request) => {
		const token = parseCookie(request.headers.cookie ?? "")[SESSION_COOKIE];
		if (!token) return null;
		const session = await sessions.resolve(handle.db, token);
		if (!session) return null;
		return {
			actor: OPERATOR,
			credential: { kind: "session", sessionId: session.id, csrfToken: session.csrfToken },
		};
	};

	function setSessionCookie(reply: FastifyReply, token: string, expiresAt: Date) {
		reply.header(
			"set-cookie",
			stringifySetCookie({
				name: SESSION_COOKIE,
				value: token,
				httpOnly: true,
				sameSite: "strict",
				path: "/",
				expires: expiresAt,
			}),
		);
	}

	const view = (session: ActiveSession): SessionView => ({
		actor: { type: "operator", id: OPERATOR.id },
		csrfToken: session.csrfToken,
		expiresAt: session.expiresAt.toISOString(),
	});

	function registerRoutes(app: FastifyInstance): void {
		app.post("/auth/login", { config: { public: true } }, async (request, reply) => {
			const body = LoginRequest.parse(request.body);
			const retryAfter = throttle.retryAfterSeconds();
			if (retryAfter > 0) {
				// Not audited: it changes nothing, and an attacker could otherwise fill the
				// append-only log.
				request.log.warn("login attempt refused: too many recent failures");
				return reply
					.header("retry-after", retryAfter)
					.code(429)
					.send({ error: "too_many_attempts" });
			}

			// Check both factors every time so the response and its timing do not say which failed.
			const passwordOk = await verifyPassword(body.password, passwordHash);
			const matched = verifyTotp(totpSecret, body.totpCode, now());
			const step = matched !== null && matched > lastTotpStep ? matched : null;

			if (!passwordOk || step === null) {
				throttle.recordFailure();
				await handle.db.insert(auditEvent).values({
					actorType: AUTH_SYSTEM.type,
					actorId: AUTH_SYSTEM.id,
					action: "operator.login_failed",
					requestId: request.id,
				});
				return reply.code(401).send({ error: "invalid_credentials" });
			}

			lastTotpStep = step;
			throttle.reset();
			const { token, session } = await handle.db.transaction(async (tx) => {
				const created = await sessions.create(tx);
				await tx.insert(auditEvent).values({
					actorType: OPERATOR.type,
					actorId: OPERATOR.id,
					action: "operator.login",
					subjectType: "operator_session",
					subjectId: created.session.id,
					requestId: request.id,
				});
				return created;
			});
			setSessionCookie(reply, token, session.expiresAt);
			return view(session);
		});

		app.get("/auth/session", async (request): Promise<SessionView> => {
			const auth = requireSession(request);
			const session = await sessions.resolve(handle.db, cookieToken(request));
			if (!session) throw new Error(`session ${auth.sessionId} vanished mid-request`);
			return view(session);
		});

		app.post("/auth/logout", async (request, reply) => {
			const auth = requireSession(request);
			await handle.db.transaction(async (tx) => {
				await sessions.revoke(tx, auth.sessionId);
				await tx.insert(auditEvent).values({
					actorType: OPERATOR.type,
					actorId: OPERATOR.id,
					action: "operator.logout",
					subjectType: "operator_session",
					subjectId: auth.sessionId,
					requestId: request.id,
				});
			});
			reply.header(
				"set-cookie",
				stringifySetCookie({
					name: SESSION_COOKIE,
					value: "",
					httpOnly: true,
					sameSite: "strict",
					path: "/",
					expires: new Date(0),
				}),
			);
			return reply.code(204).send();
		});
	}

	return { authenticate, registerRoutes };
}

function cookieToken(request: FastifyRequest): string {
	return parseCookie(request.headers.cookie ?? "")[SESSION_COOKIE] ?? "";
}

function requireSession(request: FastifyRequest) {
	const credential = request.auth?.credential;
	if (credential?.kind !== "session") {
		// A token caller on a browser-session route.
		throw new UnauthenticatedError();
	}
	return credential;
}
