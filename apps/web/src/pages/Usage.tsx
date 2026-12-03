import { type UsageRow, UsageSummary } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable, Time } from "./parts.tsx";
import { money, tokens } from "./usage-format.ts";

export function Usage() {
	const { state } = useResource(() => apiGet("/usage", UsageSummary));
	return (
		<section>
			<h2>Usage</h2>
			<Loadable state={state}>
				{(u) => (
					<>
						<p>
							<Time iso={u.from} /> to <Time iso={u.to} />. Cost is notional: what the tokens would
							cost at list price. Subscription sessions are not billed per token.
						</p>
						<p>
							{u.totals.sessions} sessions, {u.totals.failures} failed ·{" "}
							{tokens(u.totals.inputTokens)} in · {tokens(u.totals.outputTokens)} out ·{" "}
							{money(u.totals.notionalCostUsd)} notional
							{u.totals.billedCostUsd !== null && <> · {money(u.totals.billedCostUsd)} billed</>}
						</p>

						<Grouped title="By role" rows={u.byRole} />
						<Grouped title="By workflow" rows={u.byWorkflow} />
						<Grouped title="By model" rows={u.byModel} />

						<h3>Sessions</h3>
						{u.sessions.length === 0 ? (
							<p>No sessions in this range.</p>
						) : (
							<table aria-label="Sessions">
								<thead>
									<tr>
										<th>Time</th>
										<th>Role</th>
										<th>Model</th>
										<th>Workflow</th>
										<th>In</th>
										<th>Out</th>
										<th>Notional</th>
										<th>Result</th>
									</tr>
								</thead>
								<tbody>
									{u.sessions.map((s) => (
										<tr key={s.id}>
											<td>
												<Time iso={s.createdAt} />
											</td>
											<td>{s.role ?? "unknown"}</td>
											<td>{s.model ?? "unknown"}</td>
											<td>
												{s.runId ? <a href={`#/runs/${s.runId}`}>{s.workflowKey}</a> : "none"}
											</td>
											<td>{tokens(s.inputTokens)}</td>
											<td>{tokens(s.outputTokens)}</td>
											<td>{s.notionalCostUsd === null ? "n/a" : money(s.notionalCostUsd)}</td>
											<td>{s.success ? "ok" : "failed"}</td>
										</tr>
									))}
								</tbody>
							</table>
						)}
					</>
				)}
			</Loadable>
		</section>
	);
}

function Grouped({ title, rows }: { title: string; rows: UsageRow[] }) {
	if (rows.length === 0) return null;
	return (
		<>
			<h3>{title}</h3>
			<table aria-label={title}>
				<thead>
					<tr>
						<th>Name</th>
						<th>Sessions</th>
						<th>In</th>
						<th>Out</th>
						<th>Notional</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => (
						<tr key={r.key ?? "(none)"}>
							<td>{r.key ?? "unknown"}</td>
							<td>{r.sessions}</td>
							<td>{tokens(r.inputTokens)}</td>
							<td>{tokens(r.outputTokens)}</td>
							<td>{money(r.notionalCostUsd)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</>
	);
}
