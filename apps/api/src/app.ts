import type { HealthResponse } from "@factory/contracts";
import {
	ArtefactVerificationError,
	ForbiddenError,
	IdeaStateError,
	InvalidEnrolmentError,
	InvalidEventError,
	LeaseLostError,
	NotFoundError,
	RunStateError,
} from "@factory/engine";
import { createLogger, type Logger, Redactor } from "@factory/secrets";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { type ApprovalsDeps, registerApprovalRoutes } from "./approvals-routes.ts";
import { type ArtefactsDeps, registerArtefactRoutes } from "./artefacts-routes.ts";
import {
	type AuthModule,
	CsrfError,
	installAuthGuard,
	UnauthenticatedError,
} from "./auth/index.ts";
import { type IdeasDeps, registerIdeaRoutes } from "./ideas-routes.ts";
import { type RunsDeps, registerRunRoutes } from "./runs-routes.ts";
import { registerUsageRoutes, type UsageDeps } from "./usage-routes.ts";
import { registerWorkerRoutes, type WorkerDeps } from "./worker-routes.ts";

export interface RouteSummary {
	method: string;
	url: string;
}

declare module "fastify" {
	interface FastifyInstance {
		routes: readonly RouteSummary[];
	}
}

export interface AppDeps
	extends Omit<ApprovalsDeps, "engine">,
		Omit<WorkerDeps, "engine">,
		Omit<ArtefactsDeps, "engine"> {
	engine: ApprovalsDeps["engine"] &
		WorkerDeps["engine"] &
		RunsDeps["engine"] &
		UsageDeps["engine"] &
		IdeasDeps["engine"] &
		ArtefactsDeps["engine"];
	auth: AuthModule;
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
		if (error instanceof ZodError) {
			return reply.code(400).send({ error: "invalid_request", issues: error.issues });
		}
		if (error instanceof UnauthenticatedError) {
			return reply.code(401).send({ error: "unauthenticated" });
		}
		if (error instanceof CsrfError) {
			return reply.code(403).send({ error: "csrf" });
		}
		if (error instanceof InvalidEnrolmentError) {
			// One answer for unknown, used and expired, so a guesser learns nothing.
			return reply.code(403).send({ error: "invalid_enrolment_code" });
		}
		if (error instanceof LeaseLostError) {
			return reply.code(409).send({ error: "lease_lost", message: error.message });
		}
		if (error instanceof ForbiddenError) {
			return reply.code(403).send({ error: "forbidden", message: error.message });
		}
		if (error instanceof NotFoundError) {
			return reply.code(404).send({ error: "not_found", message: error.message });
		}
		if (
			error instanceof ArtefactVerificationError ||
			error instanceof InvalidEventError ||
			error instanceof IdeaStateError ||
			error instanceof RunStateError
		) {
			return reply.code(409).send({ error: "conflict", message: error.message });
		}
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

	if (deps) {
		deps.auth.registerRoutes(app);
		registerApprovalRoutes(app, deps);
		registerRunRoutes(app, deps);
		registerIdeaRoutes(app, deps);
		registerArtefactRoutes(app, deps);
		registerUsageRoutes(app, deps);
		registerWorkerRoutes(app, deps);
	}
	return app;
}
