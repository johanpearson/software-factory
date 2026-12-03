import { WORKER_TOKEN_PREFIX } from "@factory/contracts";
import type { WorkflowEngine } from "@factory/engine";
import type { Authenticate } from "./types.ts";

/**
 * Bearer-token authentication for workers. A revoked worker's token fails here on every
 * request, so revocation needs no cache invalidation.
 */
export function createWorkerAuthenticate(
	engine: Pick<WorkflowEngine, "authenticateWorker">,
): Authenticate {
	return async (request) => {
		const header = request.headers.authorization;
		if (typeof header !== "string") return null;
		const [scheme, token, ...rest] = header.split(" ");
		if (scheme !== "Bearer" || !token || rest.length > 0) return null;
		// Cheap rejection of anything that cannot be ours, such as an operator-side credential.
		if (!token.startsWith(WORKER_TOKEN_PREFIX)) return null;
		const found = await engine.authenticateWorker(token);
		if (!found) return null;
		return { actor: { type: "worker", id: found.workerId }, credential: { kind: "token" } };
	};
}

/** The first authenticator that recognises the request wins. */
export function firstOf(...authenticators: Authenticate[]): Authenticate {
	return async (request) => {
		for (const authenticate of authenticators) {
			const found = await authenticate(request);
			if (found) return found;
		}
		return null;
	};
}
