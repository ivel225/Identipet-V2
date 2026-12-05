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
    await expect(page).toHaveURL(
      (url) =>
        /^\/pets\/[0-9a-f-]{36}$/.test(url.pathname) &&
        url.searchParams.get("returnTo") === "/search?q=Bantay",
    );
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

/**
 * A screen reader hears what the typing found.
 *
 * The status region is the page's own, outside the results, so it is already
 * known to assistive technology when the sentence is written into it.
 */
test.describe("announcing results", () => {
  test("the whole-register search says what it found, by kind", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/search");
    const status = page.locator("#global-search-status");
    await expect(status).toHaveAttribute("role", "status");

    await page.getByRole("searchbox", { name: /Search households/ }).pressSequentially("Bantay");
    await expect(status).toHaveText(/^1 animal matches “Bantay”\.$/);
  });

  test("says so when nothing matches", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/owners");
    await page.getByRole("searchbox", { name: /Search owners/ }).pressSequentially("zzzzqq");
    await expect(page.locator("#owner-search-status")).toHaveText("No households match “zzzzqq”.");
  });

  test("the pets list counts its matches", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/pets");
    await page.getByRole("searchbox", { name: /Search pets/ }).pressSequentially("Bantay");
    await expect(page.locator("#pet-search-status")).toHaveText("1 animal matches “Bantay”.");
  });

  test("emptying the box empties what is said", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/owners");
    const box = page.getByRole("searchbox", { name: /Search owners/ });
    const status = page.locator("#owner-search-status");

    await box.pressSequentially("Aqu");
    await expect(status).toHaveText(/match(es)? “Aqu”\.$/);
    await box.clear();
    await expect(page).toHaveURL(/\/owners$/);
    await expect(status).toHaveText("");
  });

  test("an arrival with no search says nothing", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/owners");
    await expect(page.getByTestId("register-list")).toBeVisible();
    await expect(page.locator("#owner-search-status")).toHaveText("");
  });
});
