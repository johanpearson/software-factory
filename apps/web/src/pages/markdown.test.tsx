import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownBody } from "./MarkdownBody.tsx";

const html = (text: string) => renderToStaticMarkup(<MarkdownBody text={text} />);

describe("MarkdownBody", () => {
	it("renders a table as a table", () => {
		const out = html("| A | B |\n|---|---|\n| one | two |\n");
		expect(out).toContain("<table>");
		expect(out).toContain("<th>A</th>");
		expect(out).toContain("<td>two</td>");
	});

	// Assessments are written from web research, so their text is untrusted.
	it("still drops raw HTML", () => {
		const out = html("hello <script>alert(1)</script> <b onclick=x>bold</b>");
		expect(out).not.toContain("<script");
		expect(out).not.toContain("onclick");
	});

	it("still does not render images, so the page makes no request for the author", () => {
		expect(html("![x](https://evil.example/pixel.png)")).not.toContain("<img");
	});

	it("does not turn a javascript: link into a clickable one", () => {
		expect(html("[go](javascript:alert(1))")).not.toContain("javascript:");
	});
});
