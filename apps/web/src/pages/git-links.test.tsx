import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PullRequestLinks } from "./PullRequestLinks.tsx";
import { RepositoryLinks } from "./RepositoryLinks.tsx";

const sha = "0123456789abcdef0123456789abcdef01234567";

describe("PullRequestLinks", () => {
	it("links the pull request and the merge commit, opening outside the dashboard", () => {
		const html = renderToStaticMarkup(
			<PullRequestLinks
				pullRequest={{
					url: "https://github.com/me/incubator/pull/7",
					mergeCommitSha: sha,
					mergeCommitUrl: `https://github.com/me/incubator/commit/${sha}`,
				}}
			/>,
		);
		expect(html).toContain('href="https://github.com/me/incubator/pull/7"');
		expect(html).toContain("Pull request #7");
		expect(html).toContain(`href="https://github.com/me/incubator/commit/${sha}"`);
		expect(html).toContain("<code>0123456789ab</code>");
		expect(html).toContain('rel="noreferrer noopener"');
	});

	it("shows only the pull request before it is merged, and nothing without one", () => {
		const open = renderToStaticMarkup(
			<PullRequestLinks
				pullRequest={{
					url: "https://github.com/me/incubator/pull/3",
					mergeCommitSha: null,
					mergeCommitUrl: null,
				}}
			/>,
		);
		expect(open).toContain("Pull request #3");
		expect(open).not.toContain("merged as");
		expect(renderToStaticMarkup(<PullRequestLinks pullRequest={null} />)).toBe("");
	});
});

describe("RepositoryLinks", () => {
	it("links each repository by name", () => {
		const html = renderToStaticMarkup(
			<RepositoryLinks
				repositories={[{ name: "me/incubator", url: "https://github.com/me/incubator" }]}
			/>,
		);
		expect(html).toContain('<a href="https://github.com/me/incubator"');
		expect(html).toContain(">me/incubator</a>");
	});
});
