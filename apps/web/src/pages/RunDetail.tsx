import { RunDetail as RunDetailView } from "@factory/contracts";
import { z } from "zod";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { ArtefactList, Loadable, Time } from "./parts.tsx";

export function RunDetail({ id }: { id: string }) {
	const { state } = useResource(() => apiGet(`/runs/${id}`, RunDetailView));
	return (
		<section>
			<p>
				<a href="#/runs">← Runs</a>
			</p>
			<Loadable state={state}>
				{({ run, steps, events, artefacts }) => (
					<>
						<h2>
							{run.definitionKey} v{run.definitionVersion}
						</h2>
						<p>
							Status: <strong>{run.status}</strong>
							{run.error && <> — {run.error}</>}
						</p>
						{run.status === "waiting_approval" && (
							<p>
								<a href="#/approvals">Decide in the approvals inbox</a>
							</p>
						)}

						<h3>Steps</h3>
						<ol aria-label="Step timeline">
							{steps.map((s) => (
								<li key={s.id}>
									{s.stepKey} (attempt {s.attempt}): {s.status}
									{s.error && <> — {s.error}</>}
									<AgentResult output={s.output} />
								</li>
							))}
						</ol>

						<h3>Artefacts</h3>
						<ArtefactList artefacts={artefacts} />

						<h3>Events</h3>
						<table>
							<tbody>
								{events.map((e) => (
									<tr key={e.id}>
										<td>
											<Time iso={e.occurredAt} />
										</td>
										<td>{e.type}</td>
										<td>
											<code>{JSON.stringify(e.payload)}</code>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</>
				)}
			</Loadable>
		</section>
	);
}

/** The agent's final message, when the worker reported one. Shown as text, never as markup. */
function AgentResult({ output }: { output: unknown }) {
	const parsed = z.object({ result: z.string() }).safeParse(output);
	if (!parsed.success) return null;
	return (
		<details>
			<summary>Agent result</summary>
			<pre>{parsed.data.result}</pre>
		</details>
	);
}
