import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * A rejected submit must take the person to the reason it was rejected.
 *
 * `FormMessage` carried `tabIndex={-1}` and a comment describing it as
 * "focusable so it can be announced after a failed submit". Nothing focused
 * it — there was not one `.focus()` call in the whole application — so the
 * attribute made the intent look implemented while doing nothing.
 *
 * The cost is concrete and lands on the people this system is for. Owner
 * registration is a long form. A clerk tabs down to Save, the server refuses
 * the record, and the explanation renders at the TOP of a form they must now
 * shift-tab back through to find. `role="alert"` does get the text announced,
 * but announcing is not arriving: focus and reading position both stay on the
 * button that just failed.
 *
 * axe cannot see any of this. It checks the markup an element has, not where
 * the browser's focus went after a server action returned.
 */

async function signIn(page: Page) {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
}

/** Fills the form with a record the browser accepts and the server will not. */
async function submitInvalidOwner(page: Page) {
  await page.getByLabel("First name").fill("Marisol");
  await page.getByLabel("Last name").fill("Bagaporo");

  /*
    A contact number the browser will not block and the server will refuse.
    Client-side `required` cannot produce this state — the whole point is a
    rejection that arrives from the server AFTER the submit, which is when
    focus has already moved to the button.
  */
  await page.getByLabel("Contact number").fill("not a phone number");

  await page.getByRole("button", { name: /register owner|save changes/i }).click();
}

test.describe("a refused registration", () => {
  test("moves focus to the explanation, not just onto the screen", async ({ page }) => {
    await signIn(page);
    await page.goto("/owners/new");

    await submitInvalidOwner(page);

    const summary = page.locator("[data-form-message='error']");
    await expect(summary).toBeVisible();

    /*
      The assertion that matters. Before this, the summary was visible and
      focus was still on the submit button — so a keyboard user was told
      something was wrong and left at the far end of the form from it.
    */
    await expect(summary).toBeFocused();
  });

  /*
    The other half of this behaviour — that the summary must NOT reclaim focus
    on every render, which would trap a keyboard user mid-correction — is
    asserted in tests/unit/form-message.test.tsx, not here.

    It was written here first, and it could not fail. The fields are
    uncontrolled, so typing a correction re-renders nothing; the mutation that
    makes the effect run on every render sailed through this file untouched.
    It was deleted rather than left as a green tick that proved nothing, which
    is the same standard `pnpm check:assertions` applies to the rest of the
    suite. The unit spec drives the rerender directly and does kill it.
  */

  test("a successful submit leaves no refusal behind", async ({ page }, testInfo) => {
    await signIn(page);
    await page.goto("/owners/new");

    // Unique, because the store is shared across parallel workers and both
    // device projects.
    const surname = "Focus" + testInfo.project.name + Date.now().toString(36);

    await page.getByLabel("First name").fill("Marisol");
    await page.getByLabel("Last name").fill(surname);
    await page.getByLabel("Contact number").fill("+63 917 555 0101");
    await page.getByRole("button", { name: /register owner|save changes/i }).click();

    /*
      This form redirects to the new record on success, so there is no summary
      to focus or not focus — which is exactly why the "success must not steal
      focus" rule is asserted in tests/unit/form-message.test.tsx, where the
      component's states can be driven directly. What belongs here is the
      absence of a false refusal on the path that should work.
    */
    await expect(page.locator("[data-form-message='error']")).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp("/owners/[0-9a-f-]{36}"));
  });
});
