import { EngineError } from "./errors.ts";

/** The approval is bound to artefacts but the content cannot be checked, so it cannot be decided. */
export class ArtefactVerificationError extends EngineError {
	override name = "ArtefactVerificationError";
}
