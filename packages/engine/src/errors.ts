// Errors the engine throws on purpose. The API maps each class to an HTTP status, so they stay
// distinct. They share a base so that callers can catch "anything the engine refused".

export class EngineError extends Error {
	override name = "EngineError";
}

export class DefinitionConflictError extends EngineError {
	override name = "DefinitionConflictError";
}

/** The definition is retired, or cannot be retired: a run uses it, or the factory starts it. */
export class DefinitionStateError extends EngineError {
	override name = "DefinitionStateError";
}

export class NotFoundError extends EngineError {
	override name = "NotFoundError";
}

/** The idea is not in a state that allows the action. */
export class IdeaStateError extends EngineError {
	override name = "IdeaStateError";
}

/** The run is in a state that does not allow the command, such as archiving a running run. */
export class RunStateError extends EngineError {
	override name = "RunStateError";
}

/** The caller no longer holds the lease: it expired, ended, or belongs to another worker. */
export class LeaseLostError extends EngineError {
	override name = "LeaseLostError";
}
