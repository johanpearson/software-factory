import type { HealthResponse } from "@factory/contracts";
import { createLogger, type Logger, Redactor } from "@factory/secrets";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import { installAuthGuard } from "./auth/index.ts";
import { type AppDeps, registerDomainRoutes } from "./domain-routes.ts";
import { responseFor } from "./error-responses.ts";

export interface RouteSummary {
	method: string;
	url: string;
}

declare module "fastify" {
	interface FastifyInstance {
		routes: readonly RouteSummary[];
	}
}

/** Without `deps` only /health is served; domain routes need an engine and an auth module. */
export function buildApp(
	deps?: AppDeps,
	// Entry points pass the logger that shares the secret resolver's redactor.
	logger: Logger = createLogger({ name: "api", redactor: new Redactor(), level: "info" }),
): FastifyInstance {
	// pino's Logger and FastifyBaseLogger differ only in a generic parameter; the runtime is the same.
	const app: FastifyInstance = Fastify({ loggerInstance: logger as FastifyBaseLogger });

	app.setErrorHandler((error, _request, reply) => {
		const known = responseFor(error);
		if (known) return reply.code(known.status).send(known.body);
		// Anything else is a bug; do not leak internals to the client.
		app.log.error({ err: error }, "unhandled error");
		return reply.code(500).send({ error: "internal" });
	});

	// Lets tests prove that every mutating route is covered by the audit check.
	const routes: RouteSummary[] = [];
	app.addHook("onRoute", (route) => {
		for (const method of [route.method].flat()) routes.push({ method, url: route.url });
	});
	app.decorate("routes", routes);

	// Default-deny guard first, so it covers every route registered below.
	if (deps) installAuthGuard(app, deps.auth.authenticate);

	app.get(
		"/health",
		{ config: { public: true } },
		async (): Promise<HealthResponse> => ({ status: "ok", service: "api" }),
	);

	if (deps) registerDomainRoutes(app, deps);
	return app;
}
