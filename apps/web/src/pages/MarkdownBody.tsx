import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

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
