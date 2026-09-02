import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Finding the records that are waiting to be checked.
 *
 * `listPets({ status })` and `listOwners({ status })` both supported this from
 * the day the schema was written, and nothing in the interface ever asked for
 * it. Meanwhile the dashboard turns its "Awaiting check" figure amber the
 * moment anything is pending — an alert with no path to the thing it was
 * alerting about. Verifying a field capture is a core clinic task and it could
 * not be started from the interface.
 *
 * The dashboard figure still does not link here, deliberately: it counts
 * pending OWNERS and pending PETS together, so a link to either list would
 * land on a page showing fewer records than the number that was clicked.
 */

async function signIn(page: Page) {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
}

/** Every registration badge rendered on the page, by its raw status value. */
async function statusesOn(page: Page): Promise<string[]> {
  return page
    .locator("[data-registration-status]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-registration-status") ?? ""));
}

for (const [name, route] of [
  ["pets", "/pets"],
  ["owners", "/owners"],
] as const) {
  test.describe(`${name}: filtering by registration status`, () => {
    test("narrows the list to the requested status", async ({ page }) => {
      await signIn(page);

      await page.goto(route);
      const all = await statusesOn(page);
      expect(all.length, `${route} rendered no records to filter`).toBeGreaterThan(0);

      await page.goto(`${route}?status=verified`);
      const verified = await statusesOn(page);

      expect(verified.length, "the filter returned nothing at all").toBeGreaterThan(0);
      expect(
        [...new Set(verified)],
        "the filtered list contains a status it was not asked for",
      ).toEqual(["verified"]);

      /*
        The assertion that catches a filter which renders but does not filter.
        Without it, a page that ignored the parameter entirely would satisfy
        every check above except this one.
      */
      expect(verified.length, "filtering changed nothing").toBeLessThan(all.length);
    });

    test("an unrecognised status is ignored rather than obeyed", async ({ page }) => {
      /*
        The parameter comes from the URL, so it is attacker-controlled. It is
        validated to the four known values and anything else falls back to no
        filter — never passed through to the query, and never surfaced as an
        error page for a value someone typed.
      */
      await signIn(page);

      await page.goto(route);
      const all = await statusesOn(page);

      await page.goto(`${route}?status=' OR 1=1 --`);
      expect(await statusesOn(page), "an unknown status changed the results").toHaveLength(
        all.length,
      );
    });

    test("the control shows which filter is active", async ({ page }) => {
      /*
        Arriving at a filtered list with no visible sign of the filter is how
        someone concludes their records have vanished. The select reflects the
        URL, so the state is both visible and adjustable from where you land.
      */
      await signIn(page);
      await page.goto(`${route}?status=pending`);

      const select = page.getByLabel("Filter by registration status");
      await expect(select).toHaveValue("pending");
    });

    test("says so plainly when a filter matches nothing", async ({ page }) => {
      await signIn(page);
      // `rejected` is a real status that the seeded data does not use, so this
      // is an empty RESULT rather than an empty register — a distinction the
      // page has two different states for.
      await page.goto(`${route}?status=rejected`);

      await expect(page.getByRole("main")).toContainText(/no matches|nothing/i);
      await expect(
        page.getByText(/no .* registered yet/i),
        "an empty filter result must not claim the register is empty",
      ).toHaveCount(0);
    });
  });
}
