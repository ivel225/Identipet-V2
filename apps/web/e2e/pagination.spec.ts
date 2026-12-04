import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { APP_ORIGIN } from "./support/origins";

/**
 * The dev-session cookie, set directly.
 *
 * The same helper `app.spec.ts` declares, and for the same reason it gives:
 * driving the switcher UI means racing a Server Action before every
 * assertion, which makes a test flaky for reasons unrelated to what it
 * checks. Copied rather than shared because there is no `e2e/support/session`
 * module and adding one for two callers would be the larger change.
 */
async function viewAs(page: Page, role: "administrator") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

/**
 * Three households under a surname nothing else in the suite will match.
 *
 * The tests about the ENDS of the register need a register that does not move
 * while they walk it, and the shared fixtures store moves constantly: other
 * specs register households as they run and archive the ones they created. A
 * "Next page" link reappearing because a parallel worker registered somebody
 * is not a paging bug, and a run that reports one is a run nobody trusts.
 *
 * So those tests bring their own three rows and page over `?q=`, where the
 * total is theirs alone. The register-wide tests above stay as they are: their
 * assertions are about the SHAPE of a page and hold at any size.
 */
async function ownOwners(request: APIRequestContext, surname: string): Promise<void> {
  await request.post("/api/sync", {
    headers: { "x-identipet-dev-role": "administrator" },
    data: {
      operations: ["Ana", "Ben", "Cris"].map((firstName, index) => ({
        clientOperationId: crypto.randomUUID(),
        entity: "owner_draft",
        capturedAt: 1_756_000_000_000 + index,
        payload: {
          firstName,
          middleName: "",
          lastName: surname,
          contactNumber: "",
          email: "",
          addressLine: "",
          barangayId: "",
        },
      })),
    },
  });
}

/** A surname unique to one test, so two of them cannot collide. */
function surnameFor(testInfo: { testId: string }): string {
  return `Pagingend${testInfo.testId.replace(/[^a-z0-9]/gi, "").slice(-6)}`;
}

/**
 * Paging the register.
 *
 * The register used to render every matching household in one list, which was
 * fine while the whole register fit on a screen and stopped being fine at a
 * thousand — PostgREST's response cap — where it began failing outright.
 *
 * ## Why `?pageSize=`
 *
 * The seeded register holds six households, so exercising the control at the
 * default fifty per page would mean registering fifty-one of them first. That
 * test would be slow, would depend on what every other spec had created, and
 * would be deleted the first time somebody was in a hurry. A page size in the
 * URL is a real feature — a desk wants more rows than a phone — and it makes
 * this deterministic against the seed.
 *
 * ## Why the totals are not asserted
 *
 * The fixtures store is shared across parallel workers and several specs
 * register households and animals as they run, so "6 owners" is true of the
 * seed and not of a full suite. The assertions here are about the SHAPE of
 * paging — a full page holds exactly what was asked for, the range starts
 * where the page says, Next advances — which is what the control has to get
 * right and is true at any register size.
 *
 * ## What this caught
 *
 * The first version of the control marked a disabled step with `opacity-40`,
 * which is 1.74:1 against the page where 4.5 is the floor. The accessibility
 * suite found it, but only in a full parallel run, where other specs had
 * pushed the shared store past fifty owners and a second page appeared by
 * accident. Coverage that depends on another test's side effects is not
 * coverage, which is why the axe check below is on THIS page rather than left
 * to the route sweep.
 */

test.describe("paging the owners register", () => {
  test.beforeEach(async ({ page }) => {
    await viewAs(page, "administrator");
  });

  test("says where you are, and moves a page at a time", async ({ page }) => {
    await page.goto("/owners?pageSize=2");

    const nav = page.getByRole("navigation", { name: "owners pages" });
    await expect(nav).toBeVisible();

    /*
      The range as well as the total. "1–2 of 6 owners" answers "am I near the
      end", which is the question a count on its own cannot.
    */
    await expect(nav).toContainText(/^Showing 1–2 of \d[\d,]* owners/);
    await expect(nav.locator('[aria-current="page"]')).toHaveText("1");

    // Two rows, because that is what was asked for.
    await expect(page.getByTestId("register-list").getByRole("listitem")).toHaveCount(2);

    await nav.getByRole("link", { name: "Next page" }).click();

    // The window moved by exactly one page, which is the arithmetic that has a
    // wrong version looking right.
    await expect(page.getByRole("navigation", { name: "owners pages" })).toContainText(
      /^Showing 3.*4 of \d[\d,]* owners/,
    );
    await expect(page).toHaveURL(/[?&]page=2/);
    // The page size survives the hop. Without it, page two would silently
    // show fifty rows and the ranges would stop making sense.
    await expect(page).toHaveURL(/[?&]pageSize=2/);
  });

  test("the ends of the register have nowhere further to go", async ({
    page,
    request,
  }, testInfo) => {
    const surname = surnameFor(testInfo);
    await ownOwners(request, surname);

    await page.goto(`/owners?q=${surname}&pageSize=2`);
    const first = page.getByRole("navigation", { name: "owners pages" });

    /*
      Absent rather than present-and-inert. A focusable control that does
      nothing when you activate it is worse than one that is not there —
      somebody tabbing through has to try it to find out.
    */
    await expect(first.getByRole("link", { name: "Previous page" })).toHaveCount(0);
    await expect(first.getByRole("link", { name: "Next page" })).toHaveCount(1);

    await first.getByRole("link", { name: "Page 2" }).click();

    const last = page.getByRole("navigation", { name: "owners pages" });
    /*
      Three rows at two per page, so the last page is page two and holds one.
      Exact numbers are safe here BECAUSE the three rows are this test's own:
      against the whole register they would be a bet on what every other spec
      had created, which is how this test used to report paging bugs that were
      really a parallel worker registering a household.
    */
    await expect(last.getByRole("link", { name: "Next page" })).toHaveCount(0);
    await expect(last.getByRole("link", { name: "Previous page" })).toHaveCount(1);
    await expect(last).toContainText(/^Showing 3.*3 of 3 owners/);
  });

  /**
   * A page past the end shows the last page, not an empty register.
   *
   * A bookmark or a shared link outlives the register it was made against.
   * Showing nothing would read as "the households are gone", which is the
   * worst available answer for a register whose whole point is that records
   * are never deleted.
   */
  test("a page number past the end lands on the last page", async ({ page, request }, testInfo) => {
    const surname = surnameFor(testInfo);
    await ownOwners(request, surname);

    await page.goto(`/owners?q=${surname}&pageSize=2&page=99`);

    const nav = page.getByRole("navigation", { name: "owners pages" });
    // Clamped to the end rather than showing nothing: there is no Next from
    // here, and there are records on the page.
    await expect(nav.getByRole("link", { name: "Next page" })).toHaveCount(0);
    await expect(page.getByTestId("register-list").getByRole("listitem").first()).toBeVisible();
  });

  test("a nonsense page number is page one rather than an error", async ({ page }) => {
    await page.goto("/owners?pageSize=2&page=notanumber");

    await expect(page.getByRole("navigation", { name: "owners pages" })).toContainText(
      /Showing 1.* owners/,
    );
  });

  test("filter changes reset the page, and detail return keeps it in the URL", async ({ page }) => {
    await page.goto("/owners?pageSize=2&page=2&status=verified");
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page).not.toHaveURL(/[?&]page=2/);
    await expect(page.getByRole("navigation", { name: "owners pages" })).toContainText(
      /^Showing 1.* owners/,
    );

    await page.goto("/owners?pageSize=2&page=2");
    await page.getByTestId("register-list").getByRole("link").first().click();
    await page.getByRole("link", { name: "Back to list" }).click();
    await expect(page).toHaveURL(/[?&]page=2/);
    await expect(page).toHaveURL(/[?&]pageSize=2/);
  });

  /**
   * Paging keeps the filter, and the filter keeps its own sentence.
   *
   * Dropping `q` from the page links is the classic version of this bug: you
   * search, press Next, and are silently browsing the whole register again
   * with no indication the search is gone.
   */
  test("a search survives paging, and is named in the count", async ({ page }) => {
    await page.goto("/owners?q=Carmela&pageSize=1");

    const nav = page.getByRole("navigation", { name: "owners pages" });
    await expect(nav).toContainText("matching “Carmela”");

    await nav.getByRole("link", { name: "Next page" }).click();

    await expect(page).toHaveURL(/[?&]q=Carmela/);
    await expect(page.getByRole("navigation", { name: "owners pages" })).toContainText(
      "matching “Carmela”",
    );
  });

  test("changing the global search resets its independent result pages", async ({ page }) => {
    await page.goto("/search?q=Carmela&ownersPage=2&petsPage=3&tagsPage=4");
    await page
      .getByRole("searchbox", { name: "Search households, animals and collar tags" })
      .fill("Bantay");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/[?&]q=Bantay/);
    await expect(page).not.toHaveURL(/[?&](ownersPage|petsPage|tagsPage)=/);
  });

  /**
   * The control itself, against axe.
   *
   * The route sweep in `accessibility.spec.ts` covers `/owners`, but only ever
   * sees one page of a six-household register — so the paging steps are not on
   * the page it audits. This is the same audit, aimed at the state where the
   * control exists.
   */
  test("the paging control has no accessibility violations", async ({ page }) => {
    await page.goto("/owners?pageSize=2&page=2");
    await expect(page.getByRole("navigation", { name: "owners pages" })).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();

    expect(results.violations).toEqual([]);
  });
});

test.describe("paging the pets register", () => {
  test.beforeEach(async ({ page }) => {
    await viewAs(page, "administrator");
  });

  test("pages the same way, with its own noun", async ({ page }) => {
    await page.goto("/pets?pageSize=2");

    const nav = page.getByRole("navigation", { name: "pets pages" });
    await expect(nav).toContainText(/^Showing 1.*2 of \d[\d,]* pets/);
    await expect(page.getByTestId("register-list").getByRole("listitem")).toHaveCount(2);

    await nav.getByRole("link", { name: "Next page" }).click();
    await expect(page).toHaveURL(/[?&]page=2/);
    await expect(page.getByTestId("register-list").getByRole("listitem")).toHaveCount(2);
  });
});
