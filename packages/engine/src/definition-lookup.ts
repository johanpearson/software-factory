import type { WorkflowDefinition } from "@factory/contracts";
import { workflowDefinition } from "@factory/db";
import { and, desc, eq } from "drizzle-orm";
import type { Db, EngineContext } from "./context.ts";
import { parseDefinition } from "./definition.ts";
import { NotFoundError } from "./errors.ts";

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

async function definitionIdOf(db: Db, ref: DefinitionRef): Promise<string> {
	const [row] = await db
		.select({ id: workflowDefinition.id })
		.from(workflowDefinition)
		.where(
			and(
				eq(workflowDefinition.key, ref.key),
				ref.version === undefined ? undefined : eq(workflowDefinition.version, ref.version),
			),
		)
		.orderBy(desc(workflowDefinition.version))
		.limit(1);
	if (!row) throw new NotFoundError(`no definition ${ref.key}@${ref.version ?? "latest"}`);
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
