import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { responseFor } from "../error-responses.ts";
import { installAuthGuard } from "./guard.ts";
import { createOperatorAuth } from "./operator.ts";

describe("the session routes", () => {
	it("refuse a caller that holds a token, not a browser session", async () => {
		const app = Fastify();
		app.setErrorHandler((error, _request, reply) => {
			const known = responseFor(error);
			return reply.code(known?.status ?? 500).send(known?.body);
		});
		// A worker's credential is valid for the guard but is not an operator's session.
		installAuthGuard(app, async () => ({
			actor: { type: "worker", id: "w1" },
			credential: { kind: "token" },
		}));
		const auth = createOperatorAuth({
			handle: {} as never,
			passwordHash: "unused",
			totpSecret: "unused",
		});
		auth.registerRoutes(app);

		for (const [method, url] of [
			["GET", "/auth/session"],
			["POST", "/auth/logout"],
		] as const) {
			const res = await app.inject({ method, url, headers: { authorization: "Bearer x" } });
			expect(res.statusCode, `${method} ${url}`).toBe(401);
		}
		await app.close();
	});
});
