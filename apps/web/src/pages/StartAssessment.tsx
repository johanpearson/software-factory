import { StartAssessmentResponse } from "@factory/contracts";
import { useState } from "react";
import { ApiError, apiPost } from "../api.ts";

export function StartAssessment({ ideaId, onStarted }: { ideaId: string; onStarted: () => void }) {
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function start() {
		setBusy(true);
		setMessage(null);
		try {
			await apiPost(`/ideas/${ideaId}/assessment`, StartAssessmentResponse);
			// The reloaded idea is `assessing` and links to its run, which is the confirmation.
			onStarted();
		} catch (err) {
			setMessage(err instanceof ApiError ? err.message : "Could not start the assessment.");
			setBusy(false);
		}
	}

	return (
		<>
			{message && <p role="alert">{message}</p>}
			<button type="button" disabled={busy} onClick={start}>
				Start opportunity assessment
			</button>
		</>
	);
}
