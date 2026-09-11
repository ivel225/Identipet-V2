import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Your own account.
 *
 * The reason this page exists is a promise the interface was making and could
 * not keep: an administrator creating an account or resetting a password is
 * shown a one-time password and told the staff member should replace it, and
 * until this page there was nowhere to. A temporary password nobody can change
 * is a permanent one that several people have seen.
 *
 * The reachability tests below matter more than the form. Field Personnel hold
 * no capabilities at all and cannot open user management — if the only route to
 * a password change were through that screen, the people most likely to be
 * handed a one-time password would be the ones who could never replace it.
 *
 * These run on fixtures, which has no auth service, so the change itself is
 * not exercised here — the page says so rather than offering a form that would
 * refuse everything. The real change was verified against a live database by
 * hand: see HANDOFF.md §12.0.
 */

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

const ROLES = ["administrator", "veterinary_staff", "field_personnel"] as const;

test.describe("reaching your own account", () => {
  for (const role of ROLES) {
    test(`${role} can open it from anywhere`, async ({ page }) => {
      await viewAs(page, role);
      await page.goto("/pets");

      await page.getByRole("button", { name: "Account menu" }).click();
      await page.getByRole("link", { name: "Your account" }).click();

      await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
    });
  }

  test("it shows who you are, not who you could be", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/account");

    /*
      Scoped to the page's own summary. The header and the development role
      switcher both name the role too, so a page-wide match is a strict-mode
      violation that says nothing about this page.
    */
    await expect(page.locator("main dl")).toContainText("Field Personnel");
  });

  /*
    The page carries no capability gate, deliberately, and this asserts the
    absence rather than trusting it: a gate added here later would lock out
    exactly the staff it exists for.
  */
  test("no permission is required to reach it", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/account");

    await expect(page.getByText("You do not have access")).toHaveCount(0);
  });
});

test.describe("on a fixtures server", () => {
  test("it says there is no password to change rather than offering a dead form", async ({
    page,
  }) => {
    await viewAs(page, "administrator");
    await page.goto("/account");

    await expect(page.getByText(/no accounts, so there is no password to change/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Change password" })).toHaveCount(0);
  });
});
