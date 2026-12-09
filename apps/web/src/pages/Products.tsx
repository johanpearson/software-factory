import { ProductView } from "@factory/contracts";
import { z } from "zod";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable } from "./Loadable.tsx";
import { Time } from "./Time.tsx";

const ProductList = z.object({ products: z.array(ProductView) });

export function Products() {
	const { state } = useResource(() => apiGet("/products", ProductList));
	return (
		<section>
			<h2>Products</h2>
			<Loadable state={state}>
				{({ products }) =>
					products.length === 0 ? (
						<p>
							No products yet. Accept an idea's assessment, then create a product from the{" "}
							<a href="#/ideas">idea</a>.
						</p>
					) : (
						<table>
							<thead>
								<tr>
									<th>Product</th>
									<th>Status</th>
									<th>Created</th>
								</tr>
							</thead>
							<tbody>
								{products.map((product) => (
									<tr key={product.id}>
										<td>
											<a href={`#/products/${product.id}`}>{product.name}</a>
										</td>
										<td>{product.status}</td>
										<td>
											<Time iso={product.createdAt} />
										</td>
									</tr>
								))}
							</tbody>
						</table>
					)
				}
			</Loadable>
		</section>
	);
}
