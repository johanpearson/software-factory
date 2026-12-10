import type { WorkflowDefinition } from "@factory/contracts";
import { workflowDefinition } from "@factory/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db, EngineContext } from "./context.ts";
import { parseDefinition } from "./definition.ts";
import { DefinitionStateError, NotFoundError } from "./errors.ts";

export interface DefinitionRef {
	key: string;
	/** The latest version when absent. */
	version?: number;
}

export async function definitionById(
	ctx: EngineContext,
	db: Db,
	id: string,
): Promise<WorkflowDefinition> {
	const cached = ctx.definitions.get(id);
	if (cached) return cached;
	const [row] = await db
		.select({ definition: workflowDefinition.definition })
		.from(workflowDefinition)
		.where(eq(workflowDefinition.id, id));
	if (!row) throw new NotFoundError(`no definition ${id}`);
	const def = parseDefinition(row.definition);
	ctx.definitions.set(id, def);
	return def;
}

/**
 * The id of the version to start. The latest skips retired versions; an explicit retired version
 * is refused. FOR SHARE holds the row until the run is inserted, so a concurrent retire waits and
 * then sees the run (retire-definition.ts).
 */
async function definitionIdOf(db: Db, ref: DefinitionRef): Promise<string> {
	const [row] = await db
		.select({ id: workflowDefinition.id, retiredAt: workflowDefinition.retiredAt })
		.from(workflowDefinition)
		.where(
			and(
				eq(workflowDefinition.key, ref.key),
				ref.version === undefined
					? isNull(workflowDefinition.retiredAt)
					: eq(workflowDefinition.version, ref.version),
			),
		)
		.orderBy(desc(workflowDefinition.version))
		.limit(1)
		.for("share");
	if (!row) throw new NotFoundError(`no definition ${ref.key}@${ref.version ?? "latest"}`);
	if (row.retiredAt) throw new DefinitionStateError(`${ref.key}@${ref.version} is retired`);
	return row.id;
}

export async function resolveDefinition(
	ctx: EngineContext,
	db: Db,
	ref: DefinitionRef,
): Promise<{ id: string; def: WorkflowDefinition }> {
	const id = await definitionIdOf(db, ref);
	return { id, def: await definitionById(ctx, db, id) };
}
