import { ArchiveIdeaResponse } from "@factory/contracts";
import { useState } from "react";
import { ApiError, apiPost } from "../api.ts";

/**
 * The API refuses an idea that is being assessed (409), so callers only show this button when
 * the idea can be archived; the error message covers a status that changed since the last load.
 */
export function ArchiveIdeaButton({ ideaId, onDone }: { ideaId: string; onDone: () => void }) {
	const [message, setMessage] = useState<string | null>(null);

	async function archive() {
		setMessage(null);
		try {
			await apiPost(`/ideas/${ideaId}/archive`, ArchiveIdeaResponse);
			onDone();
		} catch (err) {
			setMessage(err instanceof ApiError ? err.message : "Could not archive the idea.");
		}
	}

	return (
		<>
			{message && <small role="alert">{message} </small>}
			<button type="button" onClick={archive}>
				Archive
			</button>
		</>
	);
}
