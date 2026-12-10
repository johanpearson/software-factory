import { expect, type Locator, type Page, test } from "@playwright/test";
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

const expectRow = (name: RegExp) => expect(page.getByRole("row", { name })).toBeVisible();
const goTo = (name: string) => page.getByRole("link", { name }).click();

/** Archives a list row, checks it is hidden, then finds it again under "Show archived". */
async function archiveAndFindAgain(rows: { active: RegExp; archived: RegExp; link: string }) {
	await page
		.getByRole("row", { name: rows.active })
		.getByRole("button", { name: "Archive" })
		.click();
	await expect(page.getByRole("link", { name: rows.link })).toHaveCount(0);

	await page.getByLabel("Show archived").check();
	const archived = page.getByRole("row", { name: rows.archived });
	await expect(archived).toBeVisible();
	// An archived item is tidied away, so it has nothing left to archive.
	await expect(archived.getByRole("button", { name: "Archive" })).toHaveCount(0);
}

/** Fills the capture form and lands on the new idea. */
async function captureIdea(fields: { title: string; description?: string; tags?: string }) {
	await page.getByLabel("Title").fill(fields.title);
	if (fields.description) await page.getByLabel("Description").fill(fields.description);
	if (fields.tags) await page.getByLabel("Tags (comma separated)").fill(fields.tags);
	await page.getByRole("button", { name: "Capture idea" }).click();
	await expect(page.getByRole("heading", { name: fields.title })).toBeVisible();
}

/** The document, the agent's account and the pull request link, all readable on the card. */
async function expectAssessmentReadable(card: Locator) {
	await expect(card.getByRole("heading", { name: "E2E assessment" })).toBeVisible();
	await expect(card).toContainText("The case for it.");
	// The agent's own account, and the pull request where the diff can be read.
	await expect(card).toContainText("Pursue: the gap is real.");
	await expect(
		card.getByRole("link", { name: "Review the diff in the pull request" }),
	).toHaveAttribute("href", "https://github.com/e2e/incubator/pull/1");
	// The front matter is shown as a line, not as markdown.
	await expect(card).toContainText("Verdict: pursue · Score: 72");
	await expect(card.getByRole("link", { name: /Commit aaaaaaaaaaaa/ })).toBeVisible();
}

/** Where the assessment run's work landed: its pull request and the incubator (#178). */
async function expectGitLinks() {
	await expect(page.getByRole("link", { name: "Pull request #1", exact: true })).toHaveAttribute(
		"href",
		"https://github.com/e2e/incubator/pull/1",
	);
	await expect(page.getByRole("link", { name: "e2e/incubator", exact: true })).toHaveAttribute(
		"href",
		"https://github.com/e2e/incubator",
	);
}

test("the idea page and the run page link to the pull request and the repository (#178)", async () => {
	await goTo("Ideas");
	await page.getByRole("link", { name: "Accepted e2e idea" }).click();
	await expectGitLinks();
	await goTo("Open the assessment run");
	await expect(page.getByRole("heading", { name: "e2e.assess v1" })).toBeVisible();
	await expectGitLinks();
});

test("operator captures an idea and starts its assessment", async () => {
	await goTo("Ideas");

	// Capturing lands on the idea, where the assessment starts.
	await captureIdea({
		title: "Issue picker",
		description: "Tells me which GitHub issue to do next.",
		tags: "dev, tools",
	});
	await expect(page.getByText("Status: captured")).toBeVisible();
	await page.getByRole("button", { name: "Start opportunity assessment" }).click();
	await goTo("Open the assessment run");
	await expect(page.getByRole("heading", { name: "opportunity.assess v3" })).toBeVisible();

	// The list shows the idea as assessing.
	await goTo("Ideas");
	await expectRow(/Issue picker\s+assessing/);
});

test("operator edits a captured idea, archives it and finds it with the archived filter (#102)", async () => {
	await goTo("Ideas");
	await captureIdea({ title: "Typo idae" });

	await page.getByRole("button", { name: "Edit idea" }).click();
	await page.getByRole("form", { name: "Edit the idea" }).getByLabel("Title").fill("Fixed idea");
	await page.getByRole("button", { name: "Save" }).click();
	await expect(page.getByRole("heading", { name: "Fixed idea" })).toBeVisible();

	// The detail page also has an "All ideas" link, so "Ideas" would match twice.
	await page.goto("/#/ideas");
	await archiveAndFindAgain({
		active: /Fixed idea\s+captured/,
		archived: /Fixed idea\s+captured \(archived\)/,
		link: "Fixed idea",
	});

	// The status filter narrows the list: this idea is captured, not accepted.
	await page.getByLabel("Status").selectOption("accepted");
	await expect(page.getByRole("link", { name: "Fixed idea" })).toHaveCount(0);
});

test("operator promotes an accepted idea and opens the new product (#125)", async () => {
	await goTo("Products");
	await expectRow(/Defined e2e product\s+defined/);

	await goTo("Ideas");
	await page.getByRole("link", { name: "Accepted e2e idea" }).click();
	await page.getByLabel("Product name").fill("E2E product");
	await page.getByRole("button", { name: "Create product" }).click();

	// Promoting lands on the product, which links back to its idea.
	await expect(page.getByRole("heading", { name: "E2E product" })).toBeVisible();
	await expect(page.getByText("Status: draft")).toBeVisible();
	await expect(page.getByRole("link", { name: "Accepted e2e idea" })).toBeVisible();
	await expect(page.getByText("e2e/incubator")).toBeVisible();
	await expect(page.getByText("Notional cost to date: $0.0000 over 0 sessions")).toBeVisible();

	// Defining starts the Stage 2 run, which the page then links to.
	await page.getByRole("button", { name: "Define product" }).click();
	await expect(page.getByText("Status: defining")).toBeVisible();
	await page.getByRole("link", { name: "Open the definition run" }).click();
	await expect(page.getByRole("heading", { name: "product.define v2" })).toBeVisible();
	await page.goBack();

	// The detail page also has an "All products" link, so "Products" would match twice.
	await page.goto("/#/products");
	await expectRow(/E2E product\s+defining/);
});

test("a defined product lists its approved documents and both runs (#197)", async () => {
	await goTo("Products");
	await page.getByRole("link", { name: "Defined e2e product" }).click();
	await expect(page.getByRole("link", { name: "Product definition" })).toBeVisible();

	const documents = page.getByRole("list", { name: "Documents" });
	await expect(documents).toContainText("products/e2e/prd.md (prd) aaaaaaaaaaaa");
	await documents.getByText("products/e2e/prd.md").click();
	await expect(documents.getByRole("heading", { name: "E2E assessment" })).toBeVisible();
	await expect(page).toHaveTitle(/^(?!pwned)/);
});

test("the cost page labels every figure notional and groups by product, role and workflow (#129)", async () => {
	await goTo("Cost");
	await expect(page.getByText(/All figures are notional/)).toBeVisible();
	for (const name of [
		"Notional cost by product, per month",
		"Notional cost by role, per week",
		"Notional cost by workflow, per week",
	]) {
		await expect(page.getByRole("heading", { name })).toBeVisible();
	}
});

test("operator retires an unused workflow version and cannot retire a used one (#133)", async () => {
	await goTo("Workflows");
	await expectRow(/e2e\.brief\s+1.*Used by runs/);
	await page
		.getByRole("row", { name: /e2e\.unused/ })
		.getByRole("button", { name: "Retire" })
		.click();
	await expectRow(/e2e\.unused\s+1.*Retired/);
});

test("operator signs in, finds the run, approves it with a reason", async () => {
	// A reload keeps the session: the cookie is HTTP-only and the CSRF token comes back with it.
	await page.goto("/#/overview");

	// The overview is the landing page and says an approval is waiting.
	await expect(page.getByRole("link", { name: "2 pending approvals" })).toBeVisible();

	// The seeded run waits at its approval.
	await goTo("Runs");
	await expect(page.getByRole("link", { name: "e2e.brief v1" })).toBeVisible();
	await expectRow(/e2e\.brief v1\s+waiting_approval/);

	await goTo("Approvals");

	// The operator reads the document on the card before deciding, and it is rendered, not run.
	const assessmentCard = page.getByRole("article", { name: "Accept the e2e opportunity" });
	await expectAssessmentReadable(assessmentCard);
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
	await goTo("Runs");
	await goTo("e2e.brief v1");
	await expect(page.getByText("Status: succeeded")).toBeVisible();
	await expect(page.getByText("approval.decided")).toBeVisible();
});

test("operator archives a finished run and finds it again with the archived filter (#56)", async () => {
	await page.goto("/#/runs");
	await archiveAndFindAgain({
		active: /e2e\.brief v1\s+succeeded/,
		archived: /e2e\.brief v1\s+succeeded \(archived\)/,
		link: "e2e.brief v1",
	});
});

test("a run that hit the usage limit shows its paused attempt and the reason", async () => {
	await page.goto("/#/overview");
	await expect(page.getByRole("status")).toContainText("Subscription paused until");

	await goTo("Runs");
	await goTo("e2e.paused v1");

	const timeline = page.getByRole("list", { name: "Step timeline" });
	await expect(timeline).toContainText(
		"draft (attempt 1): paused — Subscription usage limit reached",
	);
	// No retry was spent: the next attempt is the second, and it is waiting for the reset time.
	await expect(timeline).toContainText("draft (attempt 2): queued");
});

test("operator sets worker concurrency and quiet hours, and they are kept (#55)", async () => {
	await goTo("Settings");
	const form = page.getByRole("form", { name: "Worker settings" });
	await form.getByLabel("Jobs at once").selectOption("2");
	await form.getByLabel("Quiet hours: start no jobs between").check();
	await form.getByLabel("Start", { exact: true }).fill("22:00");
	await form.getByLabel("End", { exact: true }).fill("07:00");
	await form.getByRole("button", { name: "Save settings" }).click();
	await expect(form.getByRole("alert")).toContainText("Saved");

	await page.reload();
	await expect(form.getByLabel("Jobs at once")).toHaveValue("2");
	await expect(form.getByLabel("Start", { exact: true })).toHaveValue("22:00");
	await expect(form.getByLabel("End", { exact: true })).toHaveValue("07:00");
});
