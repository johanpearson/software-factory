import { expect, type Page, test } from "@playwright/test";
import { currentTotp, PASSWORD } from "./login.ts";

// A TOTP code works once, so the whole file signs in once and its tests share the page.
test.describe.configure({ mode: "serial" });
let page: Page;

test.beforeAll(async ({ browser }) => {
	page = await browser.newPage();
	await page.goto("/");
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByLabel("Authenticator code").fill(currentTotp());
	await page.getByRole("button", { name: "Sign in" }).click();
});

test.afterAll(async () => {
	await page.close();
});

test("operator captures an idea and starts its assessment", async () => {
	await page.getByRole("link", { name: "Ideas" }).click();
	await expect(page.getByText("No ideas yet.")).toBeVisible();

	await page.getByLabel("Title").fill("Issue picker");
	await page.getByLabel("Description").fill("Tells me which GitHub issue to do next.");
	await page.getByLabel("Tags (comma separated)").fill("dev, tools");
	await page.getByRole("button", { name: "Capture idea" }).click();

	// Capturing lands on the idea, where the assessment starts.
	await expect(page.getByRole("heading", { name: "Issue picker" })).toBeVisible();
	await expect(page.getByText("Status: captured")).toBeVisible();
	await page.getByRole("button", { name: "Start opportunity assessment" }).click();
	await page.getByRole("link", { name: "Open the assessment run" }).click();
	await expect(page.getByRole("heading", { name: "opportunity.assess v2" })).toBeVisible();

	// The list shows the idea as assessing.
	await page.getByRole("link", { name: "Ideas" }).click();
	await expect(page.getByRole("row", { name: /Issue picker\s+assessing/ })).toBeVisible();
});

test("operator signs in, finds the run, approves it with a reason", async () => {
	// A reload keeps the session: the cookie is HTTP-only and the CSRF token comes back with it.
	await page.goto("/#/overview");

	// The overview is the landing page and says an approval is waiting.
	await expect(page.getByRole("link", { name: "2 pending approvals" })).toBeVisible();

	// The seeded run waits at its approval.
	await page.getByRole("link", { name: "Runs" }).click();
	await expect(page.getByRole("link", { name: "e2e.brief v1" })).toBeVisible();
	await expect(page.getByRole("row", { name: /e2e\.brief v1\s+waiting_approval/ })).toBeVisible();

	await page.getByRole("link", { name: "Approvals" }).click();

	// The operator reads the document on the card before deciding, and it is rendered, not run.
	const assessmentCard = page.getByRole("article", { name: "Accept the e2e opportunity" });
	await expect(assessmentCard.getByRole("heading", { name: "E2E assessment" })).toBeVisible();
	await expect(assessmentCard).toContainText("The case for it.");
	// The agent's own account, and the pull request where the diff can be read.
	await expect(assessmentCard).toContainText("Pursue: the gap is real.");
	await expect(
		assessmentCard.getByRole("link", { name: "Review the diff in the pull request" }),
	).toHaveAttribute("href", "https://github.com/e2e/incubator/pull/1");
	// The front matter is shown as a line, not as markdown.
	await expect(assessmentCard).toContainText("Verdict: pursue · Score: 72");
	await expect(assessmentCard.getByRole("link", { name: /Commit aaaaaaaaaaaa/ })).toBeVisible();
	await expect(page).toHaveTitle(/^(?!pwned)/);
	await assessmentCard.getByLabel("Reason").fill("Reads well");
	await assessmentCard.getByRole("button", { name: "Approve" }).click();
	await expect(page.getByRole("article", { name: "Accept the e2e opportunity" })).toHaveCount(0);

	const card = page.getByRole("article", { name: "Approve the e2e brief" });
	await expect(card).toContainText("risk medium");

	// No reason, no decision.
	await card.getByRole("button", { name: "Approve" }).click();
	await expect(card.getByRole("alert")).toHaveText("A decision needs a reason.");

	await card.getByLabel("Reason").fill("Looks right");
	await card.getByRole("button", { name: "Approve" }).click();
	await expect(page.getByText("Nothing is waiting for you.")).toBeVisible();

	// The run finished, and its timeline says who decided.
	await page.getByRole("link", { name: "Runs" }).click();
	await page.getByRole("link", { name: "e2e.brief v1" }).click();
	await expect(page.getByText("Status: succeeded")).toBeVisible();
	await expect(page.getByText("approval.decided")).toBeVisible();
});

test("operator archives a finished run and finds it again with the archived filter (#56)", async () => {
	await page.goto("/#/runs");
	const row = page.getByRole("row", { name: /e2e\.brief v1\s+succeeded/ });
	await row.getByRole("button", { name: "Archive" }).click();
	await expect(page.getByRole("link", { name: "e2e.brief v1" })).toHaveCount(0);

	await page.getByLabel("Show archived").check();
	const archived = page.getByRole("row", { name: /e2e\.brief v1\s+succeeded \(archived\)/ });
	await expect(archived).toBeVisible();
	// An archived run is done, so it has nothing left to archive.
	await expect(archived.getByRole("button", { name: "Archive" })).toHaveCount(0);
});

test("a run that hit the usage limit shows its paused attempt and the reason", async () => {
	await page.goto("/#/overview");
	await expect(page.getByRole("status")).toContainText("Subscription paused until");

	await page.getByRole("link", { name: "Runs" }).click();
	await page.getByRole("link", { name: "e2e.paused v1" }).click();

	const timeline = page.getByRole("list", { name: "Step timeline" });
	await expect(timeline).toContainText(
		"draft (attempt 1): paused — Subscription usage limit reached",
	);
	// No retry was spent: the next attempt is the second, and it is waiting for the reset time.
	await expect(timeline).toContainText("draft (attempt 2): queued");
});
