import { ProductView } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { DefineProduct } from "./DefineProduct.tsx";
import { Loadable } from "./Loadable.tsx";
import { ProductCost } from "./ProductCost.tsx";
import { ProductDocuments } from "./ProductDocuments.tsx";
import { ProductOrigin } from "./ProductOrigin.tsx";
import { Time } from "./Time.tsx";

export function ProductDetail({ id }: { id: string }) {
	const { state, reload } = useResource(() => apiGet(`/products/${id}`, ProductView));
	return (
		<section>
			<p>
				<a href="#/products">All products</a>
			</p>
			<Loadable state={state}>
				{(product) => (
					<>
						<h2>{product.name}</h2>
						<p>
							Status: {product.status} · created <Time iso={product.createdAt} />
						</p>
						{product.status === "draft" && (
							<DefineProduct productId={product.id} onStarted={reload} />
						)}
						{product.defineRunId && (
							<p>
								<a href={`#/runs/${product.defineRunId}`}>Open the definition run</a>
							</p>
						)}
						<ProductCost productId={product.id} />
						<ProductOrigin ideaId={product.ideaId} defineRunId={product.defineRunId} />
						<h3>Documents</h3>
						<p>
							Kept in git: <code>{product.repo}</code>, under <code>{product.docsPath}</code>.
						</p>
						<ProductDocuments productId={product.id} />
					</>
				)}
			</Loadable>
		</section>
	);
}
