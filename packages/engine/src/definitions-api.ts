// The engine's workflow definition list and retiring (issue #133). Registering stays on RunsApi.
import type { DefinitionSummary } from "@factory/contracts";
import type { Actor, EngineContext } from "./context.ts";
import { loadDefinitions } from "./definitions.ts";
import { retireDefinition } from "./retire-definition.ts";
import { read, transaction } from "./unit-of-work.ts";

export class DefinitionsApi {
	readonly #ctx: EngineContext;

	constructor(ctx: EngineContext) {
		this.#ctx = ctx;
	}

	list(): Promise<DefinitionSummary[]> {
		return read(this.#ctx, (db) => loadDefinitions(db));
	}

	retire(definitionId: string, actor: Actor): Promise<DefinitionSummary> {
		return transaction(this.#ctx, (tx) => retireDefinition(this.#ctx, tx, definitionId, actor));
	}
}
