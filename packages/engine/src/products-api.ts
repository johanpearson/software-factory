// The engine's product commands and queries.
import type { ProductDocument, ProductView, UsageTotals } from "@factory/contracts";
import type { Actor, Db, EngineContext } from "./context.ts";
import { startProductDefinition } from "./define-product.ts";
import { NotFoundError } from "./errors.ts";
import { loadProductDocuments } from "./product-documents.ts";
import { loadProductUsage } from "./product-usage.ts";
import { loadProduct, loadProducts } from "./products.ts";
import { type Promotion, promoteIdea } from "./promote-idea.ts";
import { read, transaction } from "./unit-of-work.ts";

export class ProductsApi {
	readonly #ctx: EngineContext;

	constructor(ctx: EngineContext) {
		this.#ctx = ctx;
	}

	promote(promotion: Promotion, actor: Actor): Promise<ProductView> {
		return transaction(this.#ctx, (tx) => promoteIdea(tx, promotion, actor));
	}

	define(productId: string, actor: Actor): Promise<{ runId: string }> {
		return transaction(this.#ctx, (tx) => startProductDefinition(this.#ctx, tx, productId, actor));
	}

	list(limit = 50): Promise<ProductView[]> {
		return read(this.#ctx, (db) => loadProducts(db, limit));
	}

	async get(productId: string): Promise<ProductView> {
		const found = await read(this.#ctx, (db) => loadProduct(db, productId));
		if (!found) throw new NotFoundError(`no product ${productId}`);
		return found;
	}

	/** Reads something about one product, or throws NotFoundError when it does not exist. */
	#ofProduct<T>(query: {
		productId: string;
		load: (db: Db, product: ProductView) => Promise<T>;
	}): Promise<T> {
		return read(this.#ctx, async (db) => {
			const found = await loadProduct(db, query.productId);
			if (!found) throw new NotFoundError(`no product ${query.productId}`);
			return query.load(db, found);
		});
	}

	/** The documents approved at the product's definition gates, latest approved commit per path. */
	documents(query: { productId: string }): Promise<ProductDocument[]> {
		return this.#ofProduct({ ...query, load: loadProductDocuments });
	}

	/** Notional usage of the product's runs, its idea's assessments included. */
	usage(productId: string): Promise<UsageTotals> {
		return this.#ofProduct({ productId, load: loadProductUsage });
	}
}
