import { ProductDocumentsResponse } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { DocumentItem } from "./DocumentItem.tsx";
import { Loadable } from "./Loadable.tsx";

/** What the operator approved for the product. Content stays in git (ADR 0007). */
export function ProductDocuments({ productId }: { productId: string }) {
	const { state } = useResource(
		() => apiGet(`/products/${productId}/documents`, ProductDocumentsResponse),
		0,
	);
	return (
		<Loadable state={state}>
			{({ documents }) =>
				documents.length === 0 ? (
					<p>None approved yet.</p>
				) : (
					<ul aria-label="Documents">
						{documents.map((d) => (
							<DocumentItem key={d.id} document={d} />
						))}
					</ul>
				)
			}
		</Loadable>
	);
}
