import { type IdeaView, ProductView } from "@factory/contracts";
import { type FormEvent, useState } from "react";
import { ApiError, apiPost } from "../api.ts";

/** Turns an accepted idea into a product. The API refuses a second promotion with a 409. */
export function PromoteIdea({ idea }: { idea: IdeaView }) {
	const [name, setName] = useState(idea.title);
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function submit(e: FormEvent) {
		e.preventDefault();
		setBusy(true);
		setMessage(null);
		try {
			const product = await apiPost(`/ideas/${idea.id}/promote`, ProductView, { name });
			window.location.hash = `#/products/${product.id}`;
		} catch (err) {
			setMessage(err instanceof ApiError ? err.message : "Could not create the product.");
			setBusy(false);
		}
	}

	return (
		<form onSubmit={submit} aria-label="Create a product">
			<h3>Create product</h3>
			<label>
				Product name
				<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
			</label>
			{message && <p role="alert">{message}</p>}
			<button type="submit" disabled={busy || name.trim() === ""}>
				Create product
			</button>
		</form>
	);
}
