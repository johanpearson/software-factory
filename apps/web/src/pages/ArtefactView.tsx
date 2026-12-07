import { ArtefactContent, type BoundArtefact } from "@factory/contracts";
import Markdown from "react-markdown";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable } from "./parts.tsx";

/**
 * One bound artefact, shown as the operator is about to approve it: the markdown at the approved
 * commit, with a link to that commit. The text may come from the web via an agent, so it is
 * data: `skipHtml` drops raw HTML, and images are not rendered because a remote image is a
 * request the page makes on the attacker's behalf.
 */
export function ArtefactView({ artefact }: { artefact: BoundArtefact }) {
	const { state } = useResource(() => apiGet(`/artefacts/${artefact.id}/content`, ArtefactContent));
	return (
		<section aria-label={artefact.path}>
			<h5>
				<code>{artefact.path}</code> <small>({artefact.type})</small>
			</h5>
			<p>
				<a
					href={`https://github.com/${artefact.repo}/commit/${artefact.commitSha}`}
					target="_blank"
					rel="noreferrer noopener"
				>
					Commit {artefact.commitSha.slice(0, 12)}
				</a>
			</p>
			<Loadable state={state}>
				{({ content }) => (
					<div className="markdown">
						<Markdown skipHtml disallowedElements={["img"]}>
							{content}
						</Markdown>
					</div>
				)}
			</Loadable>
		</section>
	);
}
