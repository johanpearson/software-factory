import { ApprovalView, type approvalOutcomes, DecideApprovalResponse } from "@factory/contracts";
import { type FormEvent, useState } from "react";
import { z } from "zod";
import { ApiError, apiGet, apiPost } from "../api.ts";
import { useResource } from "../resource.ts";
import { ArtefactView } from "./ArtefactView.tsx";
import { ArtefactList, Loadable, Time } from "./parts.tsx";

const ApprovalList = z.object({ approvals: z.array(ApprovalView) });
type Outcome = (typeof approvalOutcomes)[number];

export function Approvals() {
	const { state, reload } = useResource(() => apiGet("/approvals?status=pending", ApprovalList));
	return (
		<section>
			<h2>Approvals inbox</h2>
			<Loadable state={state}>
				{({ approvals }) =>
					approvals.length === 0 ? (
						<p>Nothing is waiting for you.</p>
					) : (
						approvals.map((a) => <ApprovalCard key={a.id} approval={a} onDecided={reload} />)
					)
				}
			</Loadable>
		</section>
	);
}

function ApprovalCard({ approval, onDecided }: { approval: ApprovalView; onDecided: () => void }) {
	const [reason, setReason] = useState("");
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function decide(decision: Outcome) {
		if (reason.trim() === "") {
			setMessage("A decision needs a reason.");
			return;
		}
		setBusy(true);
		setMessage(null);
		try {
			const result = await apiPost(`/approvals/${approval.id}/decision`, DecideApprovalResponse, {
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
		<article aria-label={approval.requestedAction}>
			<h3>{approval.requestedAction}</h3>
			<p>
				{approval.kind} · risk <strong>{approval.risk}</strong> · requested{" "}
				<Time iso={approval.requestedAt} />
				{approval.runId && (
					<>
						{" "}
						· <a href={`#/runs/${approval.runId}`}>run</a>
					</>
				)}
			</p>
			<p>{approval.reason}</p>
			{approval.riskNotes.length > 0 && (
				<ul aria-label="Risk notes">
					{approval.riskNotes.map((n) => (
						<li key={n}>{n}</li>
					))}
				</ul>
			)}
			{approval.diffSummary && <pre>{approval.diffSummary}</pre>}
			{approval.agentMessage && (
				<>
					<h4>Agent's final message</h4>
					<blockquote>{approval.agentMessage}</blockquote>
				</>
			)}
			{approval.pullRequestUrl && (
				<p>
					<a href={approval.pullRequestUrl} target="_blank" rel="noreferrer noopener">
						Review the diff in the pull request
					</a>
				</p>
			)}
			<h4>Artefacts</h4>
			{approval.artefacts.length === 0 ? (
				<ArtefactList artefacts={[]} />
			) : (
				approval.artefacts.map((a) => <ArtefactView key={a.id} artefact={a} />)
			)}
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
		</article>
	);
}
