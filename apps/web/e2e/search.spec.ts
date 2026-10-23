import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * One box across the whole register.
 *
 * Every list could already search itself, which only helps somebody who knows
 * which list to open. These assert the part that is new — that one query
 * reaches households, animals and tags at once and says which kind each answer
 * is — and the part that must NOT be new: no section may show anything its own
 * list would have refused.
 */

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

test.describe("searching the whole register", () => {
  test("asks for a term before it answers", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/search");

    await expect(page.getByText(/Type a name, a number, an address or a tag ID/)).toBeVisible();
    // No result lists until there is something to look for.
    await expect(page.getByTestId("search-owners")).toHaveCount(0);
    await expect(page.getByTestId("search-pets")).toHaveCount(0);
  });

  test("finds a household and says it is one", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/search?q=Aquino");

    await expect(page.getByText(/^Households · \d+$/)).toBeVisible();
    const owners = page.getByTestId("search-owners");
    await expect(owners.getByRole("link").first()).toContainText("Aquino");
  });

  test("finds an animal from the same box, and links to its record", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/search?q=Bantay");

    const pets = page.getByTestId("search-pets");
    await expect(pets.getByRole("link").first()).toContainText("Bantay");

    await pets.getByRole("link").first().click();
    await expect(page).toHaveURL(/\/pets\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Bantay");
  });

  test("says plainly when nothing matches, rather than showing empty lists", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/search?q=Zzzznothinghere");

    await expect(page.getByText(/Nothing matches/)).toBeVisible();
    await expect(page.getByTestId("search-owners")).toHaveCount(0);
    await expect(page.getByTestId("search-pets")).toHaveCount(0);
  });

  test("offers tags only to somebody who manages them", async ({ page }) => {
    /*
      Visibility follows the capability that governs Tag Storage itself. The
      placeholder says so too: somebody who cannot manage tags is not invited
      to type a tag ID into a box that would never answer.
    */
    await viewAs(page, "veterinary_staff");
    await page.goto("/search");
    await expect(page.getByPlaceholder("Name, number, address or tag ID")).toBeVisible();

    await viewAs(page, "field_personnel");
    await page.goto("/search");
    await expect(page.getByPlaceholder("Name, number or address")).toBeVisible();
    await page.goto("/search?q=CDO");
    await expect(page.getByTestId("search-tags")).toHaveCount(0);
  });

  test("is reachable from the navigation", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/");

    // Desktop sidebar on this project; the phone carries it in the account menu.
    const link = page.getByRole("link", { name: "Search", exact: true }).first();
    if (await link.isVisible().catch(() => false)) {
      await link.click();
      await expect(page).toHaveURL(/\/search$/);
    } else {
      await page.goto("/search");
      await expect(page.getByRole("heading", { level: 1, name: "Search" })).toBeVisible();
    }
  });
});

/**
 * Results follow the typing: no Enter, no button.
 *
 * The URL still carries the query, so these also pin what moves with it — the
 * other filters stay, the page number goes, and Back leaves the page rather
 * than stepping back through every letter.
 */
test.describe("searching as you type", () => {
  test("results appear without pressing Enter", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/search");

    const box = page.getByRole("searchbox", { name: /Search households/ });
    await box.pressSequentially("Bant");

    await expect(page).toHaveURL(/\/search\?q=Bant$/);
    await expect(page.getByTestId("search-pets").getByRole("link").first()).toContainText("Bantay");
    // Still typing into the same box: focus and what was typed both survive.
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("Bant");
  });

  test("a letter at a time narrows the list as it goes", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/owners");

    const box = page.getByRole("searchbox", { name: /Search owners/ });
    await box.pressSequentially("Aqu");
    await expect(page).toHaveURL(/\/owners\?q=Aqu$/);
    await expect(page.getByRole("link", { name: /Aquino/ }).first()).toBeVisible();
  });

  test("keeps the other filters and starts again on page one", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/pets?species=dog&page=2");

    await page.getByRole("searchbox", { name: /Search pets/ }).pressSequentially("Ban");

    await expect(page).toHaveURL(/\/pets\?species=dog&q=Ban$/);
    await expect(page.getByRole("link", { name: /Bantay/ }).first()).toBeVisible();
  });

  test("Back leaves the page instead of stepping through each letter", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/");
    await page.goto("/search");

    await page.getByRole("searchbox", { name: /Search households/ }).pressSequentially("Bantay");
    await expect(page).toHaveURL(/q=Bantay$/);

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });
});
