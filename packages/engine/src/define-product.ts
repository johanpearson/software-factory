import type { ProductId } from "@factory/contracts";
import { idea, product } from "@factory/db";
import { and, eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, EngineContext, Tx } from "./context.ts";
import { IdeaStateError, NotFoundError } from "./errors.ts";
import { requireOperator } from "./permissions.ts";
import { startRun } from "./start-run.ts";

/** The workflow "Define product" runs (Stage 2: PRD, MVP scope and stories). */
export const PRODUCT_DEFINE_KEY = "product.define";

/** Moves a draft product to `defining` and returns what the agents read about it. */
async function claimProduct(ctx: EngineContext, tx: Tx, productId: ProductId) {
	// The status guard is in the UPDATE, so two concurrent calls cannot both pass it.
	const [claim] = await tx.db
		.update(product)
		.set({ status: "defining", updatedAt: ctx.now() })
		.where(and(eq(product.id, productId), eq(product.status, "draft")))
		.returning({ id: product.id, name: product.name, ideaId: product.ideaId });
	if (claim) return claim;
	const [current] = await tx.db
		.select({ status: product.status })
		.from(product)
		.where(eq(product.id, productId));
	if (!current) throw new NotFoundError(`no product ${productId}`);
	throw new IdeaStateError(`product is ${current.status}; only a draft product can be defined`);
}

/**
 * Starts the product.define workflow. The status change, the run and both audit events commit
 * together, so a second call cannot start a second run.
 */
export async function startProductDefinition(
	ctx: EngineContext,
	tx: Tx,
	productId: ProductId,
	actor: Actor,
): Promise<{ runId: string }> {
	requireOperator(actor, "define products");
	const claim = await claimProduct(ctx, tx, productId);
	const [source] = await tx.db
		.select({ title: idea.title, description: idea.description, tags: idea.tags })
		.from(idea)
		.where(eq(idea.id, claim.ideaId));
	if (!source) throw new Error(`product ${productId} has no idea ${claim.ideaId}`);
	const { runId } = await startRun(
		ctx,
		tx,
		{
			key: PRODUCT_DEFINE_KEY,
			// `productId` and `ideaId` fill the step variables; the rest is what the agents read.
			context: {
				productId,
				ideaId: claim.ideaId,
				product: { name: claim.name },
				idea: source,
			},
		},
		actor,
	);
	await tx.db.update(product).set({ defineRunId: runId }).where(eq(product.id, productId));
	await audit(tx.db, actor, {
		action: "product.define_started",
		subjectType: "product",
		subjectId: productId,
		data: { runId },
	});
	return { runId };
}
