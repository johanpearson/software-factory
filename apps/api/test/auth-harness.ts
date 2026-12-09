import { CSRF_HEADER, SessionView } from "@factory/contracts";
import { createDb, type DbHandle } from "@factory/db";
import type { WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import {
	createOperatorAuth,
	createWorkerAuthenticate,
	firstOf,
	hashPassword,
	LoginThrottle,
	SESSION_COOKIE,
	SessionStore,
} from "../src/auth/index.ts";
import { timeStep, totpCode } from "../src/auth/totp.ts";
import { generateTotpSecret } from "../src/auth/totp-enrolment.ts";

export const PASSWORD = "a long test passphrase";
export const TOTP_SECRET = generateTotpSecret();
const password = hashPassword(PASSWORD);

/** A movable clock shared by TOTP, sessions and the throttle, so tests never sleep. */
export class Clock {
	ms = 1_700_000_000_000;
	now = () => this.ms;
	date = () => new Date(this.ms);
	advance(ms: number) {
		this.ms += ms;
	}
	/** Moves to a fresh TOTP step (each code is single-use) and returns its code. */
	freshCode(secret = TOTP_SECRET) {
		this.advance(60_000);
		return totpCode({ secret, step: timeStep(this.date()) });
	}
}

export interface Harness {
	app: FastifyInstance;
	db: DbHandle;
	clock: Clock;
	login(overrides?: { password?: string; totpCode?: string }): ReturnType<typeof loginOn>;
	close(): Promise<void>;
}

export async function startHarness(appUrl: string, engine: WorkflowEngine): Promise<Harness> {
	const clock = new Clock();
	const db = createDb(appUrl);
	const operatorAuth = createOperatorAuth({
		handle: db,
		passwordHash: await password,
		totpSecret: TOTP_SECRET,
		sessions: new SessionStore({ now: clock.date }),
		throttle: new LoginThrottle({ now: clock.now }),
		now: clock.now,
	});
	const app = buildApp({
		engine,
		leasePollMs: 50,
		incubatorRepo: "operator/incubator",
		auth: {
			...operatorAuth,
			authenticate: firstOf(operatorAuth.authenticate, createWorkerAuthenticate(engine)),
		},
	});
	await app.ready();
	return {
		app,
		db,
		clock,
		login: (overrides) => loginOn(app, clock, overrides),
		close: async () => {
			await app.close();
			await db.close();
		},
	};
}

async function loginOn(
	app: FastifyInstance,
	clock: Clock,
	overrides: { password?: string; totpCode?: string } = {},
) {
	const res = await app.inject({
		method: "POST",
		url: "/auth/login",
		payload: {
			password: overrides.password ?? PASSWORD,
			totpCode: overrides.totpCode ?? clock.freshCode(),
		},
	});
	const setCookie = String(res.headers["set-cookie"] ?? "");
	const pair = setCookie.split(";")[0] ?? "";
	const session = res.statusCode === 200 ? SessionView.parse(res.json()) : null;
	return {
		res,
		setCookie,
		/** `name=value`, ready to send back as a Cookie header. */
		cookie: pair.startsWith(`${SESSION_COOKIE}=`) ? pair : "",
		session,
		/** Headers for a browser-style call: cookie plus CSRF token. */
		headers: {
			cookie: pair,
			[CSRF_HEADER]: session?.csrfToken ?? "",
		},
	};
}
