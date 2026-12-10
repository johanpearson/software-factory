// The engine's product commands and queries.
import type { ProductView, UsageTotals } from "@factory/contracts";
import type { Actor, EngineContext } from "./context.ts";
import { startProductDefinition } from "./define-product.ts";
import { NotFoundError } from "./errors.ts";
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

	/** Notional usage of the product's runs, its idea's assessments included. */
	async usage(productId: string): Promise<UsageTotals> {
		return read(this.#ctx, async (db) => {
			const found = await loadProduct(db, productId);
			if (!found) throw new NotFoundError(`no product ${productId}`);
			return loadProductUsage(db, found);
		});
	}
}
