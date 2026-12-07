import type { ArtefactContent } from "@factory/contracts";
import { ArtefactVerificationError, ForbiddenError, type WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { UnauthenticatedError } from "./auth/index.ts";
import { type ArtefactContentReader, contentHashOf } from "./github-artefacts.ts";

export interface ArtefactsDeps {
	engine: Pick<WorkflowEngine, "getArtefact">;
	/** Absent when no GitHub token or repository is configured. */
	artefacts?: ArtefactContentReader;
}

const IdParams = z.object({ id: z.uuid() });

export function registerArtefactRoutes(app: FastifyInstance, deps: ArtefactsDeps): void {
	// By recorded artefact id, never by repo and path from the caller, so only documents the
	// factory has bound to something can be read through the operator's token.
	app.get("/artefacts/:id/content", async (request, reply) => {
		if (!request.auth) throw new UnauthenticatedError();
		if (request.auth.actor.type !== "operator") {
			throw new ForbiddenError("only the operator reads artefact content");
		}
		const ref = await deps.engine.getArtefact(IdParams.parse(request.params).id);
		if (!deps.artefacts) {
			return reply.code(503).send({ error: "artefacts_unavailable" });
		}
		const bytes = await deps.artefacts.read(ref);
		if (!bytes) {
			throw new ArtefactVerificationError(`${ref.repo}:${ref.path} is not at ${ref.commitSha}`);
		}
		// A pinned commit cannot change, so a mismatch means the record or the source is wrong.
		if (contentHashOf(bytes) !== ref.contentHash) {
			throw new ArtefactVerificationError(
				`${ref.repo}:${ref.path} does not match its recorded hash`,
			);
		}
		const body: ArtefactContent = { ...ref, content: bytes.toString("utf8") };
		return body;
	});
}
