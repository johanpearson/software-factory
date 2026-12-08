// The engine's idea commands and queries.

import type { CreateIdeaRequest, IdeaView } from "@factory/contracts";
import { idea } from "@factory/db";
import { eq } from "drizzle-orm";
import type { Actor, EngineContext } from "./context.ts";
import { createIdea } from "./create-idea.ts";
import { NotFoundError } from "./errors.ts";
import { loadIdea, loadIdeas } from "./ideas.ts";
import { startIdeaAssessment } from "./start-assessment.ts";
import { read, transaction } from "./unit-of-work.ts";

export class IdeasApi {
	readonly #ctx: EngineContext;

	constructor(ctx: EngineContext) {
		this.#ctx = ctx;
	}

	create(input: CreateIdeaRequest, actor: Actor): Promise<IdeaView> {
		return transaction(this.#ctx, (tx) => createIdea(tx, input, actor));
	}

	list(filter: { status?: string; limit?: number } = {}): Promise<IdeaView[]> {
		return read(this.#ctx, (db) =>
			loadIdeas(db, {
				where: filter.status ? eq(idea.status, filter.status) : undefined,
				limit: filter.limit ?? 50,
			}),
		);
	}

	async get(ideaId: string): Promise<IdeaView> {
		const found = await read(this.#ctx, (db) => loadIdea(db, ideaId));
		if (!found) throw new NotFoundError(`no idea ${ideaId}`);
		return found;
	}

	startAssessment(ideaId: string, actor: Actor): Promise<{ runId: string }> {
		return transaction(this.#ctx, (tx) => startIdeaAssessment(this.#ctx, tx, ideaId, actor));
	}
}
