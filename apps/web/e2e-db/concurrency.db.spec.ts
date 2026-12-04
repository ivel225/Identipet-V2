import { test, expect } from "@playwright/test";
import { statePath } from "./support/accounts";
import { distinctName } from "./support/records";

/**
 * Optimistic concurrency, where it is actually a WHERE clause.
 *
 * The fixtures suite already proves a stale save is refused
 * (`e2e/forms.spec.ts`). It proves it against `updateWithVersion`, which
 * compares two numbers in TypeScript and is trivially correct because the store
 * is an array in one process.
 *
 * PostgreSQL keeps the same promise by a completely different mechanism:
 * `update_owner_audited` matches the supplied base version in its SQL UPDATE,
 * so a stale write matches no row at all, plus a trigger that bumps `version`
 * on every accepted write. Nothing about the TypeScript test says whether the
 * trigger fires, whether the WHERE clause is still in the function, or whether
 * the two agree.
 *
 * The failure being guarded against is a LOST UPDATE: two people editing one
 * household, the second silently overwriting the first, with no error and
 * nothing in the record to show it happened. That is not a crash somebody
 * reports — it is a contact number that quietly reverts, weeks later, and
 * nobody can say why.
 */

test.describe("two people editing one household", () => {
  test.use({ storageState: statePath("administrator") });

  test("the stale save is refused, and the first writer's value survives", async ({
    page,
    context,
  }) => {
    // Dissimilar to every earlier run's household, so the duplicate warning
    // (which this suite's residue would otherwise trigger) stays out of the way.
    const last = distinctName("Concurrent");

    // A record to fight over, created for this test so no other test's rows
    // are disturbed — this suite shares one database.
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Postgres");
    await page.getByLabel("Last name").fill(last);
    await page.getByRole("button", { name: "Register owner" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(last);

    const url = page.url();

    // Both open it at the same version.
    await page.goto(`${url}/edit`);
    const second = await context.newPage();
    await second.goto(`${url}/edit`);

    /*
      The first save succeeds and the trigger bumps `version`. Asserted on the
      URL rather than the heading: "Edit <name>" and "<name>" both contain the
      name, so a heading check cannot tell a successful save from a form that
      never submitted.
    */
    await second.getByLabel("Street address").fill("First writer wins");
    await second.getByRole("button", { name: "Save changes" }).click();
    await expect(second).toHaveURL(url);

    // The second is now holding a stale version. It must be REFUSED, not merged.
    await page.getByLabel("Street address").fill("Second writer must not clobber");
    await page.getByRole("button", { name: "Save changes" }).click();

    await expect(page.getByText("This record changed while you were editing")).toBeVisible();
    await expect(page.getByText(/it is now version/)).toBeVisible();

    /*
      And the value that survived is the FIRST writer's. Without this the test
      passes against an implementation that refuses the second save AND loses
      the first — a refusal message is not evidence that anything was kept.
    */
    await second.reload();
    await expect(second.getByText("First writer wins")).toBeVisible();
    await expect(second.getByText("Second writer must not clobber")).toHaveCount(0);

    await second.close();
  });
});
