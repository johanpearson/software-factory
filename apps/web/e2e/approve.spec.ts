import { expect, test } from "@playwright/test";
import { currentTotp, PASSWORD } from "./login.ts";

test("operator signs in, finds the run, approves it with a reason", async ({ page }) => {
	await page.goto("/");

	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByLabel("Authenticator code").fill(currentTotp());
	await page.getByRole("button", { name: "Sign in" }).click();

	// The overview is the landing page and says an approval is waiting.
	await expect(page.getByRole("link", { name: "1 pending approval" })).toBeVisible();

	// The seeded run waits at its approval.
	await page.getByRole("link", { name: "Runs" }).click();
	await expect(page.getByRole("link", { name: "e2e.brief v1" })).toBeVisible();
	await expect(page.getByRole("cell", { name: "waiting_approval" })).toBeVisible();

	await page.getByRole("link", { name: "Approvals" }).click();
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
