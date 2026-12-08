import type { UsageRow } from "@factory/contracts";
import { money } from "./money.ts";
import { tokens } from "./tokens.ts";

export function UsageGroup({ title, rows }: { title: string; rows: UsageRow[] }) {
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
