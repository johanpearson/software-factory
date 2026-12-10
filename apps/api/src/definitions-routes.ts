import type { WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { UnauthenticatedError } from "./auth/index.ts";

export interface DefinitionsDeps {
	engine: Pick<WorkflowEngine, "definitions">;
}

const IdParams = z.object({ id: z.uuid() });

// The global auth guard has already rejected anonymous callers and, for sessions, missing CSRF tokens.
export function registerDefinitionRoutes(app: FastifyInstance, deps: DefinitionsDeps): void {
	const { engine } = deps;

	app.get("/workflows", async () => ({ definitions: await engine.definitions.list() }));

	// The engine refuses non-operators and definitions a run uses, and writes the audit event.
	app.post("/workflows/:id/retire", async (request) => {
		if (!request.auth) throw new UnauthenticatedError();
		return engine.definitions.retire(IdParams.parse(request.params).id, request.auth.actor);
	});
}
