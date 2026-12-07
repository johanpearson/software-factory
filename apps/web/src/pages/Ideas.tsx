import { IdeaView } from "@factory/contracts";
import { type FormEvent, useState } from "react";
import { z } from "zod";
import { ApiError, apiGet, apiPost } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable, Time } from "./parts.tsx";

const IdeaList = z.object({ ideas: z.array(IdeaView) });

/** "a, b,, c" becomes ["a", "b", "c"]. The API checks the length and count limits. */
export function parseTags(text: string): string[] {
	return text
		.split(",")
		.map((t) => t.trim())
		.filter((t) => t !== "");
}

export function Ideas() {
	const { state, reload } = useResource(() => apiGet("/ideas", IdeaList));
	return (
		<section>
			<h2>Ideas</h2>
			<CaptureForm onCaptured={reload} />
			<h3>Captured ideas</h3>
			<Loadable state={state}>
				{({ ideas }) =>
					ideas.length === 0 ? (
						<p>No ideas yet.</p>
					) : (
						<table>
							<thead>
								<tr>
									<th>Idea</th>
									<th>Status</th>
									<th>Verdict</th>
									<th>Score</th>
									<th>Captured</th>
								</tr>
							</thead>
							<tbody>
								{ideas.map((idea) => (
									<tr key={idea.id}>
										<td>
											<a href={`#/ideas/${idea.id}`}>{idea.title}</a>
										</td>
										<td>{idea.status}</td>
										<td>{idea.verdict ?? "–"}</td>
										<td>{idea.score ?? "–"}</td>
										<td>
											<Time iso={idea.createdAt} />
										</td>
									</tr>
								))}
							</tbody>
						</table>
					)
				}
			</Loadable>
		</section>
	);
}

function CaptureForm({ onCaptured }: { onCaptured: () => void }) {
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [tags, setTags] = useState("");
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function submit(e: FormEvent) {
		e.preventDefault();
		setBusy(true);
		setMessage(null);
		try {
			const created = await apiPost("/ideas", IdeaView, {
				title,
				description,
				tags: parseTags(tags),
			});
			setTitle("");
			setDescription("");
			setTags("");
			onCaptured();
			// The next thing to do with a new idea is start its assessment, which is on its page.
			window.location.hash = `#/ideas/${created.id}`;
		} catch (err) {
			setMessage(err instanceof ApiError ? err.message : "Could not capture the idea.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<form onSubmit={submit} aria-label="Capture an idea">
			<h3>Capture an idea</h3>
			<label>
				Title
				<input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} />
			</label>
			<label>
				Description
				<textarea
					value={description}
					onChange={(e) => setDescription(e.target.value)}
					maxLength={20000}
				/>
			</label>
			<label>
				Tags (comma separated)
				<input value={tags} onChange={(e) => setTags(e.target.value)} />
			</label>
			{message && <p role="alert">{message}</p>}
			<button type="submit" disabled={busy || title.trim() === ""}>
				Capture idea
			</button>
		</form>
	);
}
