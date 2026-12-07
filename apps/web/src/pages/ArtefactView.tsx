import {
	ArtefactContent,
	type BoundArtefact,
	parseAssessmentFrontMatter,
} from "@factory/contracts";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable } from "./parts.tsx";

const FRONT_MATTER = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * An assessment's front matter is data for the engine, not prose: show its numbers on one line and
 * the rest as markdown. A file whose front matter does not parse is shown whole, so the defect is
 * visible to the operator instead of hidden.
 */
function splitAssessment(content: string): { summary: string | null; body: string } {
	const parsed = parseAssessmentFrontMatter(content);
	if (!parsed.ok) return { summary: null, body: content };
	return {
		summary: `Verdict: ${parsed.value.verdict} · Score: ${parsed.value.score}`,
		body: content.replace(FRONT_MATTER, ""),
	};
}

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
				{({ content }) => {
					const { summary, body } = splitAssessment(content);
					return (
						<>
							{summary && (
								<p>
									<strong>{summary}</strong>
								</p>
							)}
							<div className="markdown">
								<MarkdownBody text={body} />
							</div>
						</>
					);
				}}
			</Loadable>
		</section>
	);
}

/**
 * GitHub-flavoured markdown (tables, strikethrough, task lists), because the assessments use
 * tables. The plugin adds syntax only; raw HTML is still dropped and images still not rendered.
 */
export function MarkdownBody({ text }: { text: string }) {
	return (
		<Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={["img"]}>
			{text}
		</Markdown>
	);
}
