import type { HealthResponse } from "@factory/contracts";
import Fastify, { type FastifyInstance } from "fastify";

export function buildApp(): FastifyInstance {
	const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" } });

	app.get("/health", async (): Promise<HealthResponse> => ({ status: "ok", service: "api" }));

	return app;
}
