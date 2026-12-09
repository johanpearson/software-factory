import { DefineProductResponse } from "@factory/contracts";
import { useState } from "react";
import { ApiError, apiPost } from "../api.ts";

/** Starts the product.define run. The API refuses a product that is not a draft with a 409. */
export function DefineProduct({
	productId,
	onStarted,
}: {
	productId: string;
	onStarted: () => void;
}) {
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function start() {
		setBusy(true);
		setMessage(null);
		try {
			await apiPost(`/products/${productId}/define`, DefineProductResponse);
			// The reloaded product is `defining` and links to its run, which is the confirmation.
			onStarted();
		} catch (err) {
			setMessage(err instanceof ApiError ? err.message : "Could not start the definition.");
			setBusy(false);
		}
	}

	return (
		<>
			{message && <p role="alert">{message}</p>}
			<button type="button" disabled={busy} onClick={start}>
				Define product
			</button>
		</>
	);
}
