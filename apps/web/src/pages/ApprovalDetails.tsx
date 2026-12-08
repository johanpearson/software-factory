import type { ApprovalView } from "@factory/contracts";
import { Time } from "./Time.tsx";

/** Everything the operator reads before deciding, except the artefacts. */
export function ApprovalDetails({ approval }: { approval: ApprovalView }) {
	return (
		<>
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
		</>
	);
}
