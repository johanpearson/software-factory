import { Overview as OverviewView } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable } from "./Loadable.tsx";
import { money } from "./money.ts";
import { Time } from "./Time.tsx";
import { tokens } from "./tokens.ts";

export function Overview() {
	const { state } = useResource(() => apiGet("/overview", OverviewView));
	return (
		<section>
			<h2>Overview</h2>
			<Loadable state={state}>
				{(o) => (
					<>
						{o.subscriptionPausedUntil && (
							<p role="status">
								Subscription paused until <Time iso={o.subscriptionPausedUntil} />. The usage limit
								was reached; the step runs again after that.
							</p>
						)}

						<h3>Running now</h3>
						{o.runningSteps.length === 0 ? (
							<p>No agent is running.</p>
						) : (
							<ul aria-label="Running steps">
								{o.runningSteps.map((s) => (
									<li key={`${s.runId}:${s.stepKey}:${s.attempt}`}>
										<a href={`#/runs/${s.runId}`}>{s.workflowKey}</a> · step {s.stepKey} (attempt{" "}
										{s.attempt}) · {s.workerName ?? "no worker"}
									</li>
								))}
							</ul>
						)}

						<h3>Waiting for you</h3>
						<p>
							{o.pendingApprovals === 0 ? (
								"Nothing is waiting."
							) : (
								<a href="#/approvals">
									{o.pendingApprovals} pending approval{o.pendingApprovals === 1 ? "" : "s"}
								</a>
							)}
						</p>

						<h3>Recent failures</h3>
						{o.recentFailures.length === 0 ? (
							<p>No run failed in the last 7 days.</p>
						) : (
							<ul aria-label="Recent failures">
								{o.recentFailures.map((r) => (
									<li key={r.id}>
										<a href={`#/runs/${r.id}`}>
											{r.definitionKey} v{r.definitionVersion}
										</a>{" "}
										· <Time iso={r.createdAt} />
										{r.error && <> · {r.error}</>}
									</li>
								))}
							</ul>
						)}

						<h3>Usage, last 7 days</h3>
						<p>
							{o.usageLast7Days.sessions} sessions · {tokens(o.usageLast7Days.inputTokens)} in ·{" "}
							{tokens(o.usageLast7Days.outputTokens)} out ·{" "}
							{money(o.usageLast7Days.notionalCostUsd)} notional. <a href="#/usage">Details</a>
						</p>
					</>
				)}
			</Loadable>
		</section>
	);
}
