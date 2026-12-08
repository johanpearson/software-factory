import { type approvalOutcomes, DecideApprovalResponse } from "@factory/contracts";
import { type FormEvent, useState } from "react";
import { ApiError, apiPost } from "../api.ts";

type Outcome = (typeof approvalOutcomes)[number];

export function DecisionForm({
	approvalId,
	againstVerdict = false,
	onDecided,
}: {
	approvalId: string;
	/** The assessment says park or drop. Approving is still allowed; the reason says why. */
	againstVerdict?: boolean;
	onDecided: () => void;
}) {
	const [reason, setReason] = useState("");
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function decide(decision: Outcome) {
		if (reason.trim() === "") {
			setMessage(
				againstVerdict && decision === "approved"
					? "Approving against the verdict needs a reason."
					: "A decision needs a reason.",
			);
			return;
		}
		setBusy(true);
		setMessage(null);
		try {
			const result = await apiPost(`/approvals/${approvalId}/decision`, DecideApprovalResponse, {
				decision,
				reason,
			});
			if (result.result === "invalidated") {
				// The artefact changed after the request; nothing was decided, a new request is pending.
				setMessage("The artefact changed since it was requested. Review the new request.");
				setBusy(false);
			}
			onDecided();
		} catch (e) {
			setMessage(e instanceof ApiError ? e.message : "Could not record the decision.");
			setBusy(false);
		}
	}

	return (
		<form onSubmit={(e: FormEvent) => e.preventDefault()}>
			<label>
				Reason
				<textarea value={reason} onChange={(e) => setReason(e.target.value)} />
			</label>
			{message && <p role="alert">{message}</p>}
			<button type="button" disabled={busy} onClick={() => decide("approved")}>
				Approve
			</button>
			<button type="button" disabled={busy} onClick={() => decide("changes_requested")}>
				Request changes
			</button>
			<button type="button" disabled={busy} onClick={() => decide("rejected")}>
				Reject
			</button>
		</form>
	);
}
