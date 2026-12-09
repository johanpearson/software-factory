import { ProductView } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable } from "./Loadable.tsx";
import { ProductOrigin } from "./ProductOrigin.tsx";
import { Time } from "./Time.tsx";

export function ProductDetail({ id }: { id: string }) {
	const { state } = useResource(() => apiGet(`/products/${id}`, ProductView));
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
						<ProductOrigin ideaId={product.ideaId} />
						<h3>Documents</h3>
						<p>
							Kept in git: <code>{product.repo}</code>, under <code>{product.docsPath}</code>. None
							written yet.
						</p>
					</>
				)}
			</Loadable>
		</section>
	);
}
