import { expect, test } from "@playwright/test";
import { currentTotp, PASSWORD } from "./login.ts";

test("operator signs in, finds the run, approves it with a reason", async ({ page }) => {
	await page.goto("/");

	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByLabel("Authenticator code").fill(currentTotp());
	await page.getByRole("button", { name: "Sign in" }).click();

	// The overview is the landing page and says an approval is waiting.
	await expect(page.getByRole("link", { name: "2 pending approvals" })).toBeVisible();

	// The seeded run waits at its approval.
	await page.getByRole("link", { name: "Runs" }).click();
	await expect(page.getByRole("link", { name: "e2e.brief v1" })).toBeVisible();
	await expect(page.getByRole("cell", { name: "waiting_approval" })).toBeVisible();

	await page.getByRole("link", { name: "Approvals" }).click();

	// The operator reads the document on the card before deciding, and it is rendered, not run.
	const assessmentCard = page.getByRole("article", { name: "Accept the e2e opportunity" });
	await expect(assessmentCard.getByRole("heading", { name: "E2E assessment" })).toBeVisible();
	await expect(assessmentCard).toContainText("The case for it.");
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
