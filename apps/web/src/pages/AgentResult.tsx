import { z } from "zod";

/** The agent's final message, when the worker reported one. Shown as text, never as markup. */
export function AgentResult({ output }: { output: unknown }) {
	const parsed = z.object({ result: z.string() }).safeParse(output);
	if (!parsed.success) return null;
	return (
		<details>
			<summary>Agent result</summary>
			<pre>{parsed.data.result}</pre>
		</details>
	);
}
