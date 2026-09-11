import { test, expect, type Browser, type Page } from "@playwright/test";
import { ACCOUNTS, PASSWORD, statePath } from "./support/accounts";
import { DB_ORIGIN } from "../e2e/support/origins";

/**
 * Cutting a device off.
 *
 * `public.trusted_devices` had been a complete table since migration 003 with
 * nothing reading or writing it, and the service worker had a purge handler
 * built for a message nothing sent. HANDOFF §10.9 called that worse than an
 * obvious gap, because the schema read as though the feature worked.
 *
 * What it now guarantees, and what these tests are shaped around: a revoked
 * device's NEXT request is refused, and the page it lands on empties its cached
 * copies of the register. Not that a phone switched off in a drawer is wiped —
 * nothing runs there, and there is no push channel in a localhost pilot.
 *
 * ## Why a second browser context
 *
 * The revocation and its victim have to be different browsers, because that is
 * the situation: an administrator at a desk cutting off a phone somebody else
 * is holding. Doing both in one context would test a session ending itself,
 * which is sign-out and is already covered.
 */

const FIELD = ACCOUNTS.field_personnel;

/**
 * A browser that signs in for real, so it gets a device row and a cookie.
 *
 * `storageState` is cleared EXPLICITLY, and that is not defensive — without it
 * this context arrives already signed in as the administrator. `browser.newContext()`
 * inherits the `storageState` from the describe block's `test.use()` in this
 * Playwright version, so a context created here carries `sb-127-auth-token` and
 * `identipet_device` from the outer fixture; `/sign-in` then redirects to the
 * dashboard and every assertion below waits for a form that will never render.
 * That cost two debugging rounds before it was measured rather than assumed.
 *
 * `baseURL` is passed for the opposite reason: that one is NOT inherited, and a
 * relative `goto` without it hangs until the timeout.
 */
async function signInFresh(
  browser: Browser,
): Promise<{ context: Awaited<ReturnType<Browser["newContext"]>>; page: Page }> {
  const context = await browser.newContext({
    baseURL: DB_ORIGIN,
    storageState: { cookies: [], origins: [] },
  });
  const page = await context.newPage();

  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(FIELD.email);
  await page.getByRole("textbox", { name: "Password", exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText(FIELD.name, { exact: false }).first()).toBeVisible({
    timeout: 20_000,
  });

  return { context, page };
}

test.describe("an administrator revoking somebody's device", () => {
  test.use({ storageState: statePath("administrator") });

  test("registers on sign-in, then stops working when it is revoked", async ({ page, browser }) => {
    /*
      Signing in is what registers the device. Asserted before revoking
      anything, because a test that revokes a device which was never listed
      would pass against an application that registers nothing at all.
    */
    const held = await signInFresh(browser);
    await expect(held.page).not.toHaveURL(/sign-in/);

    await page.goto("/users");
    const card = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
    const devices = card.getByTestId("trusted-device");
    await expect(devices.first()).toBeVisible();

    const before = await devices.count();
    expect(before).toBeGreaterThan(0);

    /*
      Row 0 is the device that just signed in — the list is ordered by
      registration, newest first, and nothing reorders it when a status
      changes. Addressed POSITIONALLY rather than by `filter({ hasText: "in
      use" })`, which is what the first version did: that locator stops
      matching the moment the row is revoked and silently re-resolves to the
      next live device, so every assertion afterwards was about a different
      phone. It cost two rounds of confusing failures.
    */
    const live = card.getByTestId("trusted-device").first();
    await expect(live).toHaveAttribute("data-device-status", "in-use");
    await live
      .getByLabel("Why this device is being revoked")
      .fill("Handset handed back to stores.");
    await live.getByRole("button", { name: "Revoke device" }).click();

    /*
      The confirmation is the ROW, not a message. This form only renders while
      the device is live, so a successful revocation unmounts it — see the note
      on `RevokeDeviceForm`. What an administrator sees is the row flipping, and
      that is what is asserted.
    */
    await expect(live).toHaveAttribute("data-device-status", "revoked");
    await expect(live).toContainText(ACCOUNTS.administrator.name);

    /*
      And now the phone. Its session cookie is untouched and still valid — what
      changed is a row in a table it has never seen — so this is the assertion
      that the check runs on the REQUEST rather than at sign-in.
    */
    await held.page.goto("/owners");
    await expect(held.page).toHaveURL(/sign-in/);
    await expect(held.page.getByText(/an administrator revoked it/)).toBeVisible();

    await held.context.close();
  });

  /**
   * A revoked device is not un-revoked by signing in again — it becomes a new
   * one, and the revocation stays on the record.
   *
   * The alternative would make the audit trail lie: an administrator cuts off a
   * lost phone, whoever has it signs in, and the row that said it was revoked
   * quietly says it is fine again. Migration 019 refuses un-revocation in a
   * trigger for that reason; this is the same rule seen from the screen.
   */
  test("signing in again makes a new device rather than restoring the old", async ({
    page,
    browser,
  }) => {
    const first = await signInFresh(browser);
    await first.context.close();

    await page.goto("/users");
    const card = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
    const live = card.getByTestId("trusted-device").first();
    await live.getByLabel("Why this device is being revoked").fill("Lost during a barangay round.");
    await live.getByRole("button", { name: "Revoke device" }).click();
    await expect(live).toHaveAttribute("data-device-status", "revoked");

    const second = await signInFresh(browser);
    await expect(second.page).not.toHaveURL(/sign-in/);
    await second.context.close();

    await page.goto("/users");
    const after = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();

    // The revoked one is still listed, and says who cut it off.
    /*
      Filtered by the ATTRIBUTE, not the word. A live row's text contains "Why
      this device is being revoked" — the reason field's label — so filtering
      on "revoked" matches every device on the card.
    */
    const revoked = after.locator('[data-device-status="revoked"]').first();
    await expect(revoked).toBeVisible();
    await expect(revoked).toContainText(ACCOUNTS.administrator.name);
  });

  /** A revocation with no reason is refused, because "why" is the whole record. */
  test("will not revoke without a reason", async ({ page, browser }) => {
    const held = await signInFresh(browser);
    await held.context.close();

    await page.goto("/users");
    const card = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
    const live = card.getByTestId("trusted-device").first();

    await live.getByLabel("Why this device is being revoked").fill("x");
    await live.getByRole("button", { name: "Revoke device" }).click();

    /*
      The browser's own `minLength` stops the submit, so the device is still in
      use afterwards — which is the property worth asserting. The server checks
      it too, and that half is covered by `revoke_device`'s own reason guard in
      the schema-invariant suite.
    */
    await expect(live).toHaveAttribute("data-device-status", "in-use");
  });
});

test.describe("what the trail says about a revocation", () => {
  test.use({ storageState: statePath("administrator") });

  test("records who cut the device off, and why", async ({ page, browser }) => {
    const reason = `Reassigned to the Lapasan team ${Date.now()}.`;

    const held = await signInFresh(browser);
    await held.context.close();

    await page.goto("/users");
    const card = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
    const live = card.getByTestId("trusted-device").first();
    await live.getByLabel("Why this device is being revoked").fill(reason);
    await live.getByRole("button", { name: "Revoke device" }).click();
    await expect(live).toHaveAttribute("data-device-status", "revoked");

    await page.goto("/audit");

    /*
      The entry is written by `revoke_device`, inside the same transaction as
      the revocation — so this also asserts the two cannot come apart.
    */
    const entry = page
      .getByTestId("audit-entry")
      .filter({ hasText: "Device revoked" })
      .filter({ hasText: reason })
      .filter({ hasText: ACCOUNTS.administrator.name })
      .first();

    await expect(entry).toBeVisible();
  });
});
