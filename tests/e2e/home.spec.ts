import { expect, test } from "@playwright/test";

test("sem sessão, o console leva ao login", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveURL(/\/login$/);
  await expect(page).toHaveTitle("issue-pilot");
  await expect(page.getByRole("heading", { level: 1, name: "issue-pilot" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
});
