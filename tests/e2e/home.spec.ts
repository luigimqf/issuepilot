import { expect, test } from "@playwright/test";

test("página inicial do console carrega", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle("issue-pilot");
  await expect(page.getByRole("heading", { level: 1, name: "issue-pilot" })).toBeVisible();
  await expect(page.getByText("Console em construção.")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
});
