import type { WorkflowDefinition, WorkflowDefinitionInput } from "@factory/contracts";
import { workflowDefinition } from "@factory/db";
import { and, eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, Db } from "./context.ts";
import { parseDefinition } from "./definition.ts";
import { hashDefinition } from "./definition-hash.ts";
import { DefinitionConflictError } from "./errors.ts";

interface StoredDefinition {
	id: string;
	created: boolean;
}

async function insertDefinition(db: Db, def: WorkflowDefinition, hash: string) {
	const [inserted] = await db
		.insert(workflowDefinition)
		.values({ key: def.key, version: def.version, hash, definition: def })
		.onConflictDoNothing()
		.returning({ id: workflowDefinition.id });
	return inserted;
}

async function existingDefinition(db: Db, def: WorkflowDefinition) {
	const [existing] = await db
		.select({ id: workflowDefinition.id, hash: workflowDefinition.hash })
		.from(workflowDefinition)
		.where(and(eq(workflowDefinition.key, def.key), eq(workflowDefinition.version, def.version)));
	if (!existing) throw new Error("definition insert conflicted but no row found");
	return existing;
}

/**
 * Stores a definition version. Re-registering identical content is a no-op; different content
 * under an existing version is refused, because runs are pinned to it.
 */
export async function registerDefinition(
	db: Db,
	input: WorkflowDefinitionInput | unknown,
	actor: Actor,
): Promise<StoredDefinition> {
	const def = parseDefinition(input);
	const hash = hashDefinition(def);
	const inserted = await insertDefinition(db, def, hash);
	if (inserted) {
		await audit(db, actor, {
			action: "workflow_definition.registered",
			subjectType: "workflow_definition",
			subjectId: inserted.id,
			data: { key: def.key, version: def.version, hash },
		});
		return { id: inserted.id, created: true };
	}
	const existing = await existingDefinition(db, def);
	if (existing.hash !== hash) {
		throw new DefinitionConflictError(
			`${def.key}@${def.version} already exists with different content; bump the version`,
		);
	}
	return { id: existing.id, created: false };
}
