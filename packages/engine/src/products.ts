// Product queries and the row mapping.
import type { ProductStatus, ProductView } from "@factory/contracts";
import { product, type schema } from "@factory/db";
import { desc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

type Db = NodePgDatabase<typeof schema>;

export function toProductView(row: typeof product.$inferSelect): ProductView {
	return {
		id: row.id,
		ideaId: row.ideaId,
		name: row.name,
		status: row.status as ProductStatus,
		repo: row.repo,
		docsPath: row.docsPath,
		defineRunId: row.defineRunId,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function loadProducts(db: Db, limit: number): Promise<ProductView[]> {
	const rows = await db
		.select()
		.from(product)
		.orderBy(desc(product.createdAt), desc(product.id))
		.limit(limit);
	return rows.map(toProductView);
}

/** Returns null when the product does not exist. */
export async function loadProduct(db: Db, productId: string): Promise<ProductView | null> {
	const [row] = await db.select().from(product).where(eq(product.id, productId)).limit(1);
	return row ? toProductView(row) : null;
}
