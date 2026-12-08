import { WORKER_TOKEN_PREFIX } from "@factory/contracts";
import type { WorkflowEngine } from "@factory/engine";
import type { Authenticate } from "./types.ts";

/** The token in `Authorization: Bearer <token>`, or null for any other shape of header. */
function bearerToken(header: string | undefined): string | null {
	if (typeof header !== "string") return null;
	const [scheme, token, ...rest] = header.split(" ");
	if (scheme !== "Bearer" || rest.length > 0) return null;
	return token || null;
}

/**
 * Bearer-token authentication for workers. A revoked worker's token fails here on every
 * request, so revocation needs no cache invalidation.
 */
export function createWorkerAuthenticate(engine: Pick<WorkflowEngine, "workers">): Authenticate {
	return async (request) => {
		const token = bearerToken(request.headers.authorization);
		// Cheap rejection of anything that cannot be ours, such as an operator-side credential.
		if (!token?.startsWith(WORKER_TOKEN_PREFIX)) return null;
		const found = await engine.workers.authenticate(token);
		if (!found) return null;
		return { actor: { type: "worker", id: found.workerId }, credential: { kind: "token" } };
	};
}
