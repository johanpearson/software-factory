import { ProductId, PromoteIdeaRequest } from "@factory/contracts";
import type { Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { UnauthenticatedError } from "./auth/index.ts";

export interface ProductsDeps {
	engine: Pick<WorkflowEngine, "products">;
	/** Where a new product's documents live. Absent when FACTORY_INCUBATOR_REPO is not set. */
	incubatorRepo?: string;
}

const IdParams = z.object({ id: z.uuid() });
const ProductParams = z.object({ id: ProductId });

export function registerProductRoutes(app: FastifyInstance, deps: ProductsDeps): void {
	const { engine } = deps;

	function actorOf(request: FastifyRequest): Actor {
		if (!request.auth) throw new UnauthenticatedError();
		return request.auth.actor;
	}

	app.get("/products", async (request) => {
		actorOf(request);
		return { products: await engine.products.list() };
	});

	app.get("/products/:id", async (request) => {
		actorOf(request);
		return engine.products.get(ProductParams.parse(request.params).id);
	});

	app.get("/products/:id/documents", async (request) => {
		actorOf(request);
		return {
			documents: await engine.products.documents(ProductParams.parse(request.params).id),
		};
	});

	app.get("/products/:id/usage", async (request) => {
		actorOf(request);
		return engine.products.usage(ProductParams.parse(request.params).id);
	});

	app.post("/products/:id/define", async (request, reply) => {
		const actor = actorOf(request);
		const started = await engine.products.define(ProductParams.parse(request.params).id, actor);
		return reply.code(201).send(started);
	});

	app.post("/ideas/:id/promote", async (request, reply) => {
		const actor = actorOf(request);
		const ideaId = IdParams.parse(request.params).id;
		const input = PromoteIdeaRequest.parse(request.body);
		if (!deps.incubatorRepo) {
			return reply.code(503).send({
				error: "not_configured",
				message: "FACTORY_INCUBATOR_REPO is not set, so there is nowhere to keep documents",
			});
		}
		const product = await engine.products.promote(
			{ ideaId, input, repo: deps.incubatorRepo },
			actor,
		);
		return reply.code(201).send(product);
	});
}
