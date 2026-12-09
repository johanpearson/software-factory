import type { ProductView, PromoteIdeaRequest } from "@factory/contracts";
import { idea, product } from "@factory/db";
import { eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, Tx } from "./context.ts";
import { IdeaStateError, NotFoundError } from "./errors.ts";
import { requireOperator } from "./permissions.ts";
import { toProductView } from "./products.ts";

export interface Promotion {
	ideaId: string;
	input: PromoteIdeaRequest;
	/** The repository that holds the product's documents; the incubator until product repos exist. */
	repo: string;
}

/** Locks the idea row and refuses unless it is accepted and has no product yet. */
async function lockPromotable(tx: Tx, ideaId: string): Promise<void> {
	const { db } = tx;
	const [found] = await db
		.select({ status: idea.status })
		.from(idea)
		.where(eq(idea.id, ideaId))
		.for("update");
	if (!found) throw new NotFoundError(`no idea ${ideaId}`);
	if (found.status !== "accepted") {
		throw new IdeaStateError(`idea is ${found.status}; only an accepted idea becomes a product`);
	}
	const [existing] = await db
		.select({ id: product.id })
		.from(product)
		.where(eq(product.ideaId, ideaId));
	if (existing) throw new IdeaStateError(`idea already has product ${existing.id}`);
}

/**
 * Turns an accepted idea into a product. The idea row is locked so two promotions cannot race;
 * the unique index on `idea_id` is the backstop. Promoting twice is refused, not repeated.
 */
export async function promoteIdea(
	tx: Tx,
	{ ideaId, input, repo }: Promotion,
	actor: Actor,
): Promise<ProductView> {
	requireOperator(actor, "promote ideas");
	await lockPromotable(tx, ideaId);
	// The path needs the id, so pick it here rather than let the database default decide.
	const id = crypto.randomUUID();
	const [row] = await tx.db
		.insert(product)
		.values({ id, ideaId, name: input.name, repo, docsPath: `products/${id}` })
		.returning();
	if (!row) throw new Error("product insert returned nothing");
	await audit(tx.db, actor, {
		action: "product.created",
		subjectType: "product",
		subjectId: id,
		data: { ideaId, name: row.name },
	});
	return toProductView(row);
}
