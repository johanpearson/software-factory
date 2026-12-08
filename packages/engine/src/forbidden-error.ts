import { EngineError } from "./errors.ts";

/** The actor may not perform this action, whatever the input. */
export class ForbiddenError extends EngineError {
	override name = "ForbiddenError";
}
