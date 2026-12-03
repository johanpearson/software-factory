import type { HealthResponse } from "@factory/contracts";
import {
	ArtefactVerificationError,
	ForbiddenError,
	InvalidEventError,
	NotFoundError,
} from "@factory/engine";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import {
	type ApprovalsDeps,
	registerApprovalRoutes,
	UnauthenticatedError,
} from "./approvals-routes.ts";

export interface AppDeps extends ApprovalsDeps {}

/** Without `deps` only /health is served; domain routes need an engine and an actor resolver. */
export function buildApp(deps?: AppDeps): FastifyInstance {
	const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" } });

	app.setErrorHandler((error, _request, reply) => {
		if (error instanceof ZodError) {
			return reply.code(400).send({ error: "invalid_request", issues: error.issues });
		}
		if (error instanceof UnauthenticatedError) {
			return reply.code(401).send({ error: "unauthenticated" });
		}
		if (error instanceof ForbiddenError) {
			return reply.code(403).send({ error: "forbidden", message: error.message });
		}
		if (error instanceof NotFoundError) {
			return reply.code(404).send({ error: "not_found", message: error.message });
		}
		if (error instanceof ArtefactVerificationError || error instanceof InvalidEventError) {
			return reply.code(409).send({ error: "conflict", message: error.message });
		}
		// Anything else is a bug; do not leak internals to the client.
		app.log.error({ err: error }, "unhandled error");
		return reply.code(500).send({ error: "internal" });
	});

	app.get("/health", async (): Promise<HealthResponse> => ({ status: "ok", service: "api" }));

	if (deps) registerApprovalRoutes(app, deps);
	return app;
}
