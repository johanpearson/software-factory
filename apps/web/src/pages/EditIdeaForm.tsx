import { IdeaView } from "@factory/contracts";
import { type FormEvent, useState } from "react";
import { ApiError, apiPost } from "../api.ts";
import { parseTags } from "./CaptureForm.tsx";

/** Shown only while the idea is captured; after that the API refuses edits (409). */
export function EditIdeaForm({ idea, onSaved }: { idea: IdeaView; onSaved: () => void }) {
	const [editing, setEditing] = useState(false);
	const [title, setTitle] = useState(idea.title);
	const [description, setDescription] = useState(idea.description);
	const [tags, setTags] = useState(idea.tags.join(", "));
	const [message, setMessage] = useState<string | null>(null);

	async function save(e: FormEvent) {
		e.preventDefault();
		setMessage(null);
		try {
			await apiPost(`/ideas/${idea.id}`, IdeaView, {
				title,
				description,
				tags: parseTags(tags),
			});
			setEditing(false);
			onSaved();
		} catch (err) {
			setMessage(err instanceof ApiError ? err.message : "Could not save the idea.");
		}
	}

	if (!editing) {
		return (
			<button type="button" onClick={() => setEditing(true)}>
				Edit idea
			</button>
		);
	}
	return (
		<form onSubmit={save} aria-label="Edit the idea">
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
			<button type="submit" disabled={title.trim() === ""}>
				Save
			</button>{" "}
			<button type="button" onClick={() => setEditing(false)}>
				Cancel
			</button>
		</form>
	);
}
