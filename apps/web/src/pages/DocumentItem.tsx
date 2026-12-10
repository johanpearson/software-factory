import type { ProductDocument } from "@factory/contracts";
import { useState } from "react";
import { ArtefactView } from "./ArtefactView.tsx";

/** One document, closed until the operator opens it, so the page fetches only what is read. */
export function DocumentItem({ document }: { document: ProductDocument }) {
	const [open, setOpen] = useState(false);
	return (
		<li>
			<details onToggle={(e) => setOpen(e.currentTarget.open)}>
				<summary>
					{document.title ?? document.path} <small>({document.type})</small>{" "}
					<code>{document.commitSha.slice(0, 12)}</code>
				</summary>
				{open && <ArtefactView artefact={document} />}
			</details>
		</li>
	);
}
