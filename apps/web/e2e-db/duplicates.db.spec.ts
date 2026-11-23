import { test, expect, type Page } from "@playwright/test";
import { statePath } from "./support/accounts";
import { distinctName } from "./support/records";

/**
 * The duplicate warning, now that PostgreSQL is what ranks.
 *
 * `findPossibleDuplicateOwners` used to fetch the whole register and sort it in
 * TypeScript. It is now a `similarity()` query against the trigram index
 * migration 018 builds — so the code the fixtures suite exercises and the code
 * the pilot runs are, for this feature, entirely different implementations.
 *
 * `pnpm check:duplicate-parity` proves the two rank identically over the seeded
 * register: same households, same order, same scores. What it cannot show is
 * that the SCREEN still works — that the ids the function returns are read back
 * through a policy-checked query, ordered by the ranking rather than by
 * whatever the second read produced, and rendered where a clerk will see them
 * before pressing Create.
 *
 * That is what this covers, and it is the half a parity check structurally
 * cannot reach.
 */

const warning = (page: Page) => page.getByRole("status").filter({ hasText: "Possible duplicate" });

/*
  The form now asks BEFORE saving when the name is close to an existing
  household ("This household may already be registered"), and saves only once
  the clerk ticks "Not the same household — save anyway". These tests are about
  the warning on the record page AFTER saving, so they take that step when it
  is offered; when it is not offered, nothing changes.
*/
async function saveAnywayIfAsked(page: Page): Promise<void> {
  const asked = page.getByTestId("duplicate-warning");
  const saved = page.getByRole("heading", { level: 1 }).filter({ hasNotText: "Register an owner" });
  await expect(asked.or(saved)).toBeVisible();
  if (await asked.isVisible()) {
    await asked.getByLabel("Not the same household — save anyway").check();
    await page.getByRole("button", { name: "Register owner" }).click();
  }
}

test.describe("registering a household that already exists", () => {
  test.use({ storageState: statePath("administrator") });

  async function register(page: Page, first: string, last: string): Promise<string> {
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill(first);
    await page.getByLabel("Last name").fill(last);
    await page.getByRole("button", { name: "Register owner" }).click();
    await saveAnywayIfAsked(page);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(last);
    return new URL(page.url()).pathname.split("/").pop()!;
  }

  test("the second one is flagged, and names the first", async ({ page }) => {
    const last = distinctName("Duplicado");

    const first = await register(page, "Rosalia", last);
    await register(page, "Rosalia", last);

    /*
      Read on the SECOND record's page: the warning is what a clerk sees when
      they open the household they have just created, and it has to name the
      other one for them to act on it.
    */
    await expect(warning(page)).toBeVisible();
    await expect(warning(page)).toContainText(`Rosalia ${last}`);

    /*
      And it links to the record it is warning about, not just to its name.
      Addressed BY NAME rather than as "the only link in the warning": this
      suite leaves its records behind, so a run's warning can legitimately list
      more than one household.
    */
    await expect(warning(page).getByRole("link", { name: `Rosalia ${last}` })).toHaveAttribute(
      "href",
      `/owners/${first}`,
    );
  });

  /**
   * A near miss is flagged too, which is the case the trigram measure is for.
   *
   * An exact match could be caught by an equality check. A transposed letter
   * could not, and a clerk typing from a handwritten form is exactly where the
   * duplicate comes from.
   */
  test("a one-letter difference is still flagged", async ({ page }) => {
    const stem = distinctName("Villanuev");

    await register(page, "Rodrigo", `${stem}a`);
    await register(page, "Rodrigo", `${stem}o`);

    await expect(warning(page)).toBeVisible();
    await expect(warning(page)).toContainText(`Rodrigo ${stem}a`);
  });

  /**
   * A household that resembles nothing is not flagged.
   *
   * Without this the suite passes against a query that flags everything, which
   * is the failure mode a threshold exists to prevent — and a warning that
   * appears on every registration is a warning nobody reads by the second week.
   */
  test("an unrelated household is not flagged", async ({ page }) => {
    await register(page, "Bienvenido", distinctName("Sinsemejanza"));
    await expect(warning(page)).toHaveCount(0);
  });

  /**
   * The middle name is not part of the comparison, and this is the case that
   * would have changed silently when the ranking moved into SQL.
   *
   * `owners.full_name` includes the middle name and carries the trigram index
   * migration 002 built. The rule compares first-and-last only, on purpose:
   * middle names are recorded as full, initial or nothing, so including one
   * makes "Maria C. Santos" and "Maria Santos" look less alike than they are.
   * Ranking against `full_name` because its index was already there would have
   * been the easy mistake.
   */
  test("a middle name does not hide a duplicate", async ({ page }) => {
    const last = distinctName("Int");

    const plain = await register(page, "Ana", last);

    /*
      A LONG middle name, and short names either side of it.

      The first version used "Dela Rosa" against a ten-letter surname, and the
      mutation checker reported the guard SURVIVED: folding a short middle name
      into a long name barely moves the trigram score — 0.68 against a
      threshold of 0.45 — so the warning appeared either way and the test could
      not tell the two rules apart. Three names of real length take it to 0.36,
      below the threshold, so a rule that compares the middle name genuinely
      stops flagging this household and the test says so.

      Measured rather than guessed: `similarity` was run against the same
      strings before this was written.
    */
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Ana");
    await page.getByLabel("Middle name").fill("Bartolome Villanueva Concepcion");
    await page.getByLabel("Last name").fill(last);
    await page.getByRole("button", { name: "Register owner" }).click();
    await saveAnywayIfAsked(page);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(last);

    await expect(warning(page)).toBeVisible();
    await expect(warning(page).getByRole("link", { name: `Ana ${last}` })).toHaveAttribute(
      "href",
      `/owners/${plain}`,
    );
  });
});
