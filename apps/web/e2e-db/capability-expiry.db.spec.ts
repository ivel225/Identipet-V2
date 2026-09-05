import { test, expect, type Browser } from "@playwright/test";
import { ACCOUNTS, statePath } from "./support/accounts";
import { DB_ORIGIN } from "../e2e/support/origins";

/**
 * A permission exception that expires today.
 *
 * The interface and the database each evaluate the expiry, and both are
 * deliberate: the policy evaluates it so a lapsed grant cannot be used, and the
 * session evaluates it so the interface stops offering the control at the same
 * moment. `supabase-session.ts` says as much, and adds that if the two ever
 * disagree the database wins — "a button that is offered and refused is a bug".
 *
 * Nothing had ever checked whether they agree, and the answer is the whole
 * reason this file exists. `expires_at` is a `timestamptz`, and the write put
 * the administrator's date string straight into it, so PostgreSQL read
 * `'2026-09-05'` as `2026-09-05 00:00:00+00` — MIDNIGHT AT THE START of the
 * stated day. `has_capability` then refused from the first second of the day
 * the administrator meant the grant to still cover, while the session, which
 * read the same value as the END of that day, went on offering the control.
 *
 * So an exception granted "until Thursday" was dead all Thursday, and the only
 * symptom was a screen that refused somebody who could see the permission
 * listed against their own name.
 *
 * ## What this test can and cannot notice
 *
 * It is the INTEGRATION check — that the write, the policy and the session all
 * agree — and its sensitivity depends on the hour. The two readings of a dated
 * expiry are sixteen hours apart (end of day in Manila against midnight UTC),
 * so "is this grant in force" can only tell them apart for sixteen hours out
 * of twenty-four. Between local midnight and eight in the morning, UTC is
 * still the previous day and a grant dated today is in the future under both
 * readings.
 *
 * That is not a flaw to be cleverly fixed: no choice of date distinguishes
 * them in that window, because liveness is a single comparison against a
 * moving clock. It is why the mutation for this rule points at
 * `grantExpiryInstant` and is covered by unit tests that inject their own
 * clock. The harness found this the hard way — the mutation was originally
 * aimed at the write, and it SURVIVED a run that happened at 00:38 in Cagayan
 * de Oro.
 *
 * ## Why the assertion is the two halves together
 *
 * Either half alone can be satisfied by the wrong fix. "The server allows it"
 * passes if the expiry stops being enforced at all; "the interface shows it"
 * passes if the interface never checks. What has to hold is that they answer
 * the same question the same way on the day it matters.
 */

/**
 * Today, in the pilot's own timezone.
 *
 * Not the runner's. A machine set to UTC crosses midnight eight hours before
 * Cagayan de Oro does, so a test that asked its own clock for "today" would
 * assert about yesterday for eight hours of every day — and would do it as an
 * intermittent failure, which is the kind that gets retried rather than read.
 * The Philippines has observed UTC+8 with no daylight saving since 1978, so
 * this is a fixed shift rather than a lookup.
 */
function todayInPilotZone(): string {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

const FIELD = ACCOUNTS.field_personnel;

/**
 * A second browser, holding the field worker's session.
 *
 * The session was captured by the setup project before this grant existed, and
 * that is not a problem here: `getSupabaseViewer` reads the profile and its
 * capability grants from the database on EVERY request, so a session carries
 * an identity and never a cached set of permissions. If it did cache them, the
 * expiry could not be enforced at all between sign-ins.
 */
async function signInAsHolder(browser: Browser) {
  const context = await browser.newContext({
    storageState: statePath("field_personnel"),
    // Not inherited by `browser.newContext()`. Without it a relative `goto`
    // hangs until the timeout rather than failing with something that names
    // the cause.
    baseURL: DB_ORIGIN,
  });
  const page = await context.newPage();
  return { context, page };
}

test.describe("an exception that expires today", () => {
  test.use({ storageState: statePath("administrator") });

  /*
    Cleanup in afterEach rather than a `finally` inside each test.

    A `finally` that drives the page runs AFTER a timeout has already torn the
    context down, so its own failure — "Target page, context or browser has
    been closed" — is the one Playwright reports, and the assertion that
    actually failed never appears. That cost a debugging round trip here; the
    hook runs with a live page and leaves the real failure as the failure.

    It must also tolerate there being nothing to remove: a test that failed
    before saving the exception has nothing to clean up, and a cleanup step
    that then fails would turn one red test into two.
  */
  test.afterEach(async ({ page }) => {
    await page.goto("/users");
    const card = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
    const remove = card.getByRole("button", { name: "Remove exception" });
    if ((await remove.count()) === 0) return;
    await remove.first().click();
    await expect(card.getByTestId("capability-exception")).toHaveCount(0);
  });

  test("is still in force, in the interface and in the database alike", async ({
    page,
    browser,
  }) => {
    const today = todayInPilotZone();

    await page.goto("/users");
    const card = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();

    await card.getByRole("button", { name: "Permission exception" }).click();
    await card.getByLabel("Permission").selectOption("view_audit_log");
    await card
      .getByLabel("Reason")
      .fill("Covering the clerk's audit review until the end of today.");
    await card.getByLabel("Expires").fill(today);
    await card.getByRole("button", { name: "Save exception" }).click();

    // The interface's answer: the exception is listed and in force.
    await expect(page.getByText(/now holds view_audit_log/)).toBeVisible();
    await expect(card.getByTestId("capability-exception")).toHaveCount(1);

    /*
      The database's answer, asked as the person who holds it — a fresh context
      so the grant is evaluated on a real request rather than read from a
      session captured before it existed.
    */
    const held = await signInAsHolder(browser);

    await held.page.goto("/audit");

    /*
      The failure this catches: "You do not have access" on a page whose
      permission the administrator granted an hour ago and which the /users
      screen still lists against this person's name.
    */
    await expect(held.page.getByText("You do not have access")).toHaveCount(0);
    await expect(held.page.getByTestId("audit-entry").first()).toBeVisible();

    await held.context.close();
  });

  /**
   * The other side of the same rule: yesterday's exception is over.
   *
   * Without this the fix for the test above could simply be "stop enforcing
   * expiry", which would pass it and turn every dated exception into a
   * permanent one — the opposite of why exceptions are dated.
   */
  test("yesterday's is over, in the interface and in the database alike", async ({
    page,
    browser,
  }) => {
    const yesterday = new Date(Date.now() + 8 * 60 * 60 * 1000 - 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    await page.goto("/users");
    const card = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();

    await card.getByRole("button", { name: "Permission exception" }).click();
    await card.getByLabel("Permission").selectOption("view_audit_log");
    await card.getByLabel("Reason").fill("Cover that has already ended; recorded for the trail.");
    await card.getByLabel("Expires").fill(yesterday);
    await card.getByRole("button", { name: "Save exception" }).click();

    const held = await signInAsHolder(browser);

    await held.page.goto("/audit");
    await expect(held.page.getByText("You do not have access")).toBeVisible();

    await held.context.close();
  });
});
