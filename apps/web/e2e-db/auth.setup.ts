import { test as setup, expect } from "@playwright/test";
import { ACCOUNTS, PASSWORD, statePath, type Role } from "./support/accounts";

/**
 * Real sign-ins, once, reused by every test in this suite.
 *
 * The fixtures suite sets a cookie naming a role and moves on. Nothing like
 * that exists here: the development session is gated on the fixtures flag, so
 * in this build the only way to become somebody is to type their password into
 * the form they actually use. That is the point — a session obtained this way
 * carries a real JWT, so every policy evaluates against a real `auth.uid()`
 * and these tests can see refusals the other suite cannot.
 *
 * Signing in once per role and saving the storage state keeps that from
 * costing a form submission per test. The sign-in budget is not a concern
 * either way, since it is spent by FAILURES and a correct password costs
 * nothing — but a few hundred pointless round trips to the auth service is
 * still a few hundred.
 */

for (const role of Object.keys(ACCOUNTS) as Role[]) {
  const account = ACCOUNTS[role];

  setup(`sign in as ${role}`, async ({ page }) => {
    await page.goto("/sign-in");

    await page.getByLabel("Email address").fill(account.email);
    /*
      By ROLE and accessible name, not by label text, because the password field
      now carries a "Show password" toggle and neither label query can tell them
      apart. `getByLabel("Password")` matches a case-insensitive substring, so it
      found the input AND the toggle and strict mode refused it. Making it exact
      matched NOTHING: `getByLabel` compares the <label>'s text, which is
      "Password*", while the asterisk is aria-hidden. The accessible name is
      exactly "Password", and Playwright's own snapshot at the failure lists
      `textbox "Password"` and `button "Show password"`, so this matches one
      element. Both failures stopped this setup and silently skipped every
      database spec behind it. `devices.db.spec.ts` and
      `staff-accounts.db.spec.ts` fill the same field the same way.
    */
    await page.getByRole("textbox", { name: "Password", exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();

    /*
      Assert on the signed-in shell, not the URL.

      A refused sign-in re-renders `/sign-in` at the same path with a message on
      it, so waiting for a URL would pass on a redirect that never happened. The
      header naming the person is the first thing that is only true once the
      session exists.
    */
    await expect(page.getByText(account.name, { exact: false }).first()).toBeVisible({
      timeout: 20_000,
    });

    await page.context().storageState({ path: statePath(role) });
  });
}
