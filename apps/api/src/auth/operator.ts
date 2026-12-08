import { LoginRequest, type SessionView } from "@factory/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { type CredentialPolicy, checkCredentials } from "./credentials.ts";
import {
	ACTORS,
	closeSession,
	openSession,
	recordFailedLogin,
	type SessionStorage,
} from "./operator-audit.ts";
import { cookieToken, sessionCookie } from "./session-cookie.ts";
import { type ActiveSession, SessionStore } from "./sessions.ts";
import { LoginThrottle } from "./throttle.ts";
import { type Authenticate, type AuthModule, UnauthenticatedError } from "./types.ts";

export interface OperatorAuthOptions {
	handle: SessionStorage["handle"];
	passwordHash: string;
	totpSecret: string;
	sessions?: SessionStore;
	throttle?: LoginThrottle;
	now?: () => number;
}

/** What every handler of the module shares. */
interface OperatorContext extends SessionStorage {
	credentials: CredentialPolicy;
	throttle: LoginThrottle;
}

type Login = ReturnType<typeof LoginRequest.parse>;

const view = (session: ActiveSession): SessionView => ({
	actor: { type: "operator", id: ACTORS.operator.id },
	csrfToken: session.csrfToken,
	expiresAt: session.expiresAt.toISOString(),
});

async function login(ctx: OperatorContext, request: FastifyRequest, reply: FastifyReply) {
	const body = LoginRequest.parse(request.body);
	const retryAfter = ctx.throttle.retryAfterSeconds();
	if (retryAfter > 0) {
		// Not audited: it changes nothing, and an attacker could otherwise fill the append-only log.
		request.log.warn("login attempt refused: too many recent failures");
		return reply.header("retry-after", retryAfter).code(429).send({ error: "too_many_attempts" });
	}

	const step = await checkCredentials(ctx.credentials, body);
	if (step === null) {
		ctx.throttle.recordFailure();
		await recordFailedLogin(ctx, request);
		return reply.code(401).send({ error: "invalid_credentials" });
	}
	ctx.credentials.lastStep = step;
	ctx.throttle.reset();
	const { token, session } = await openSession(ctx, request);
	reply.header("set-cookie", sessionCookie(token, session.expiresAt));
	return view(session);
}

async function currentSession(ctx: OperatorContext, request: FastifyRequest) {
	const auth = requireSession(request);
	const session = await ctx.sessions.resolve(ctx.handle.db, cookieToken(request));
	if (!session) throw new Error(`session ${auth.sessionId} vanished mid-request`);
	return view(session);
}

/** Single-operator login: password + TOTP, then an HTTP-only SameSite=Strict session cookie. */
export function createOperatorAuth(options: OperatorAuthOptions): AuthModule {
	const ctx: OperatorContext = {
		handle: options.handle,
		credentials: {
			passwordHash: options.passwordHash,
			totpSecret: options.totpSecret,
			now: options.now ?? Date.now,
			lastStep: -1,
		},
		sessions: options.sessions ?? new SessionStore(),
		throttle: options.throttle ?? new LoginThrottle(),
	};

	const authenticate: Authenticate = async (request) => {
		const token = cookieToken(request);
		if (!token) return null;
		const session = await ctx.sessions.resolve(ctx.handle.db, token);
		if (!session) return null;
		return {
			actor: ACTORS.operator,
			credential: { kind: "session", sessionId: session.id, csrfToken: session.csrfToken },
		};
	};

	const registerRoutes = (app: FastifyInstance): void => {
		app.post("/auth/login", { config: { public: true } }, (request, reply) =>
			login(ctx, request, reply),
		);
		app.get("/auth/session", (request): Promise<SessionView> => currentSession(ctx, request));
		app.post("/auth/logout", async (request, reply) => {
			await closeSession(ctx, {
				sessionId: requireSession(request).sessionId,
				request,
			});
			reply.header("set-cookie", sessionCookie("", new Date(0)));
			return reply.code(204).send();
		});
	};
	return { authenticate, registerRoutes };
}

function requireSession(request: FastifyRequest) {
	const credential = request.auth?.credential;
	if (credential?.kind !== "session") {
		// A token caller on a browser-session route.
		throw new UnauthenticatedError();
	}
	return credential;
}
