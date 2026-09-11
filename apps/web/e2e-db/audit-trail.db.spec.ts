import { test, expect } from "@playwright/test";
import { ACCOUNTS, statePath } from "./support/accounts";

/**
 * That the audit trail is real.
 *
 * Every other test in this suite asks whether somebody is allowed to do a
 * thing. This one asks whether the record of their having done it survives —
 * which is the property this application is built around. The brief's rule is
 * soft archive and audited corrections rather than deletion, and the register
 * holds household addresses; if `audit_events` were quietly not being written,
 * nothing anywhere would say so. Every screen would work. Every capability
 * check would pass. The log would simply be shorter than the truth.
 *
 * The fixtures suite asserts audit entries too, against an array in memory that
 * `record()` pushes to directly. Here the same call goes through PostgREST into
 * a table with its own policy — a different mechanism with its own way of
 * failing silently, since a refused insert on a fire-and-forget audit write is
 * exactly the kind of thing an application swallows.
 */

const FIELD = ACCOUNTS.field_personnel;

test.describe("the audit trail", () => {
  test.use({ storageState: statePath("administrator") });

  test("records an action, who did it, and the reason they gave", async ({ page }) => {
    const reason = `Temporary cover while the clerk is on leave ${Date.now()}.`;

    await page.goto("/users");

    const card = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
    await card.getByRole("button", { name: "Permission exception" }).click();
    await card.getByLabel("Permission").selectOption("view_audit_log");
    await card.getByLabel("Reason").fill(reason);
    await card.getByRole("button", { name: "Save exception" }).click();

    await expect(page.getByText(/now holds view_audit_log/)).toBeVisible();

    try {
      await page.goto("/audit");

      /*
        All three parts, in one entry. Any two of them without the third is a
        log that cannot answer the question an audit asks: an action with no
        actor, an actor with no reason, or a reason attached to nothing.
      */
      const entry = page
        .getByTestId("audit-entry")
        .filter({ hasText: "Permission granted" })
        .filter({ hasText: reason })
        .filter({ hasText: ACCOUNTS.administrator.name })
        .first();

      await expect(entry).toBeVisible();
    } finally {
      await page.goto("/users");
      const cleanup = page.getByRole("listitem").filter({ hasText: FIELD.name }).first();
      await cleanup.getByRole("button", { name: "Remove exception" }).click();
      await expect(cleanup.getByTestId("capability-exception")).toHaveCount(0);
    }
  });

  /**
   * The other half: removing the exception is audited too.
   *
   * A trail that records grants and not revocations tells a story where
   * permissions only ever accumulate, and "why does this person no longer hold
   * export access" becomes unanswerable.
   */
  test("records the removal as well as the grant", async ({ page }) => {
    await page.goto("/audit");

    await expect(
      page.getByTestId("audit-entry").filter({ hasText: "Permission revoked" }).first(),
    ).toBeVisible();
  });

  /**
   * An entry written by `record()` itself, rather than by a database function.
   *
   * The grant above used to be the proof that `record()` reaches PostgreSQL.
   * Since permission changes began writing their entry in the same transaction
   * as the change, it passes without `record()` being called at all — the
   * mutation harness showed it, reporting the guard SURVIVED with the database
   * branch of `record()` deleted. A report export still records through
   * `record()`, so that is what this asserts.
   *
   * On the entry's TIME, not its presence. This suite never resets the
   * database, so an export from any earlier run would satisfy "an entry
   * exists" with the write broken.
   */
  test("records an export as it happens", async ({ page }) => {
    // Slack for the database clock and this machine's disagreeing slightly.
    const startedAt = Date.now() - 5_000;

    const response = await page.request.get("/api/reports/owners");
    expect(response.status()).toBe(200);

    await page.goto("/audit");
    // Newest first, so the first match is the latest export by this account.
    const entry = page
      .getByTestId("audit-entry")
      .filter({ hasText: "Report exported" })
      .filter({ hasText: ACCOUNTS.administrator.name })
      .first();
    await expect(entry).toBeVisible();

    const occurredAt = await entry.locator("time").first().getAttribute("datetime");
    expect(Date.parse(occurredAt ?? "")).toBeGreaterThanOrEqual(startedAt);
  });
});

test.describe("reading the audit trail", () => {
  test.use({ storageState: statePath("field_personnel") });

  /**
   * It is capability-gated like everything else, and worth asserting here
   * rather than assuming: the log names who did what to which household, so
   * it is at least as sensitive as the records it describes.
   */
  test("needs view_audit_log", async ({ page }) => {
    await page.goto("/audit");
    await expect(page.getByText("You do not have access")).toBeVisible();
  });
});
