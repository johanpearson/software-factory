// The engine's idea commands and queries.

import type { CreateIdeaRequest, IdeaView, UpdateIdeaRequest } from "@factory/contracts";
import { idea } from "@factory/db";
import { and, eq, isNull, type SQL } from "drizzle-orm";
import { archiveIdea } from "./archive-idea.ts";
import type { Actor, CommandResult, EngineContext } from "./context.ts";
import { createIdea } from "./create-idea.ts";
import { editIdea } from "./edit-idea.ts";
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

	list(
		filter: { status?: string; archived?: "hide" | "show"; limit?: number } = {},
	): Promise<IdeaView[]> {
		const conditions: (SQL | undefined)[] = [
			filter.status ? eq(idea.status, filter.status) : undefined,
			filter.archived === "show" ? undefined : isNull(idea.archivedAt),
		];
		return read(this.#ctx, (db) =>
			loadIdeas(db, { where: and(...conditions), limit: filter.limit ?? 50 }),
		);
	}

	async get(ideaId: string): Promise<IdeaView> {
		const found = await read(this.#ctx, (db) => loadIdea(db, ideaId));
		if (!found) throw new NotFoundError(`no idea ${ideaId}`);
		return found;
	}

	edit(ideaId: string, changes: UpdateIdeaRequest, actor: Actor): Promise<IdeaView> {
		return transaction(this.#ctx, (tx) => editIdea(this.#ctx, tx, { ideaId, changes }, actor));
	}

	archive(ideaId: string, actor: Actor): Promise<CommandResult> {
		return transaction(this.#ctx, (tx) => archiveIdea(this.#ctx, tx, ideaId, actor));
	}

	startAssessment(ideaId: string, actor: Actor): Promise<{ runId: string }> {
		return transaction(this.#ctx, (tx) => startIdeaAssessment(this.#ctx, tx, ideaId, actor));
	}
}
