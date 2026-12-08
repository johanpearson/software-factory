import type { Actor } from "./context.ts";
import { ForbiddenError } from "./forbidden-error.ts";

/**
 * Only an operator may do this. The check lives in the engine, not only at the HTTP edge, so no
 * caller inside the process (worker routes, agents, jobs) can do it by construction.
 */
export function requireOperator(actor: Actor, what: string): void {
	if (actor.type !== "operator") throw new ForbiddenError(`${actor.type} actors cannot ${what}`);
}
