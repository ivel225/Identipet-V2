import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * The way UP, from every page that is not a destination in the navigation.
 *
 * The shell has a sidebar on a desktop and a five-slot bar on a phone, and
 * both list top-level destinations only. From a record, an edit form or the
 * account page, the only way out was the browser's own back gesture — which
 * works, but is invisible, and leaves somebody on a phone tapping "Owners" in
 * the bar to escape a pet they opened from a scan.
 *
 * These assert the link EXISTS and that it arrives somewhere: a parent link
 * that points at a route which 404s is worse than no link at all.
 *
 * Every locator is scoped to the page header inside `main`. Unscoped, "Owners"
 * also matches the sidebar's own navigation link — which happens to go to the
 * same place, so the tests would have passed whether or not the header link
 * existed at all.
 *
 * Deliberately a parent link rather than history back. A form that submitted
 * and redirected leaves a stale form one step back, and a resolved scan leaves
 * a flow that is finished; "back" would return somebody to a page that no
 * longer describes the register.
 */

/**
 * The way-up link itself, by testid.
 *
 * Not by its text: "Owners" also names the sidebar's navigation link, and
 * scoping by role alone matched the header's own "Register owner" action. The
 * testid names the one element these tests are about.
 */
const wayUp = (page: Page) => page.getByTestId("page-parent");

const OWNER = "c0000000-0000-4000-8000-000000000001";
const PET = "d0000000-0000-4000-8000-000000000001";

const PAGES = [
  { what: "owner registration", path: "/owners/new", label: "Owners", lands: "/owners" },
  { what: "owner record", path: `/owners/${OWNER}`, label: "Back to list", lands: "/owners" },
  { what: "pet registration", path: "/pets/new", label: "Pets", lands: "/pets" },
  { what: "pet record", path: `/pets/${PET}`, label: "Back to list", lands: "/pets" },
  { what: "the account page", path: "/account", label: "Dashboard", lands: "/" },
] as const;

test.beforeEach(async ({ page }) => {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
});

for (const { what, path, label, lands } of PAGES) {
  test(`${what} offers the way up, and it goes there`, async ({ page }) => {
    await page.goto(path);

    const up = wayUp(page);
    await expect(up).toBeVisible();
    await expect(up).toHaveText(label);

    await up.click();
    await expect(page).toHaveURL(new RegExp(`${lands.replace("/", "\/")}$`));
  });
}

test("an edit form goes up to the record it is editing, not to the list", async ({ page }) => {
  await page.goto(`/owners/${OWNER}/edit`);

  // Named by the record, because that is what it returns to.
  const up = wayUp(page);
  await expect(up).toHaveText("Carmela B. Aquino");

  await up.click();
  await expect(page).toHaveURL(new RegExp(`/owners/${OWNER}$`));
});

test("a top-level destination has no way up, because there is nowhere above it", async ({
  page,
}) => {
  /*
    The owners list is reachable from the navigation on every screen. A "back"
    on it would point at the dashboard for no reason other than symmetry, and a
    control that exists everywhere stops being read anywhere.
  */
  await page.goto("/owners");
  await expect(wayUp(page)).toHaveCount(0);
});
