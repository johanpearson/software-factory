import type { ArtefactRef } from "@factory/contracts";
import type { ReactNode } from "react";
import { ApiError } from "../api.ts";
import type { Resource } from "../resource.ts";

export function Loadable<T>({
	state,
	children,
}: {
	state: Resource<T>;
	children: (data: T) => ReactNode;
}) {
	if (state.kind === "loading") return <p>Loading…</p>;
	if (state.kind === "error") {
		return (
			<p role="alert">
				{state.error instanceof ApiError ? state.error.message : "Could not load this page."}
			</p>
		);
	}
	return <>{children(state.data)}</>;
}

export function Time({ iso }: { iso: string }) {
	return <time dateTime={iso}>{new Date(iso).toLocaleString()}</time>;
}

/** Content stays in git (ADR 0007); the dashboard shows where it is and which version was bound. */
export function ArtefactList({
	artefacts,
}: {
	artefacts: readonly (ArtefactRef & { title?: string | null })[];
}) {
	if (artefacts.length === 0) return <p>None.</p>;
	return (
		<ul>
			{artefacts.map((a) => (
				<li key={`${a.repo}:${a.path}@${a.commitSha}`}>
					{a.title ?? a.path} <small>({a.type})</small>
					<br />
					<code>
						{a.repo}:{a.path}@{a.commitSha.slice(0, 12)}
					</code>
					<br />
					<small>
						<code>{a.contentHash}</code>
					</small>
				</li>
			))}
		</ul>
	);
}
