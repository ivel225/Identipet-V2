import { test, expect } from "@playwright/test";
import { statePath } from "./support/accounts";
import { createPet, uniqueName } from "./support/records";

/**
 * Searching, where the substring match is a SQL pattern.
 *
 * `repository.supabase.ts` says the two backends "have to agree about what a
 * search RETURNS", and gives that as its reason for matching substrings with
 * `ilike` rather than reaching for full-text search. They did not agree.
 *
 * The fixture store searches with `includes()`, which treats every character as
 * itself. PostgreSQL's `ilike` does not: `%` matches any run of characters and
 * `_` matches exactly one, so wrapping a raw term in `%…%` handed the user's
 * own text to the pattern matcher as syntax. Typing a single per cent sign into
 * the search box returned EVERY household in the register — 54 of 54 against
 * the seeded database — where the fixtures backend returns none.
 *
 * The fixtures suite cannot see this. There is no pattern matcher behind it,
 * so `%` is a character there and always was. It is visible only from here —
 * and the first two tests below were confirmed failing against the code as it
 * stood before the term was escaped.
 */

test.describe("a search term that looks like a SQL pattern", () => {
  test.use({ storageState: statePath("administrator") });

  /**
   * The register is not a wildcard away.
   *
   * Asserted against a search that DOES match, rather than against a row count
   * on its own: "fewer than everything" is also satisfied by a filter that
   * silently returns nothing, which would be a different bug wearing the same
   * green tick.
   */
  test("a per cent sign matches per cent signs, not everything", async ({ page }) => {
    const name = uniqueName("Wildcard");
    await createPet(page, name);

    // The control: an ordinary term finds the animal it names.
    await page.goto(`/pets?q=${encodeURIComponent(name)}`);
    await expect(page.getByText(name).first()).toBeVisible();

    /*
      And a wildcard finds nothing, because no animal's name, breed, colour or
      markings contain a literal per cent sign. Before the term was escaped
      this listed the whole register.
    */
    await page.goto("/pets?q=%25");
    await expect(page.getByText(name)).toHaveCount(0);
  });

  /**
   * `_` is the other wildcard, and the quieter one.
   *
   * A single `_` matches any one character, so `%a_b%` matched "Carmela B."
   * — a household nobody searching for `a_b` was looking for. Unlike `%` it
   * narrows rather than opens, so it produces a plausible-looking wrong answer
   * instead of an obviously wrong one, which is the harder kind to notice.
   */
  test("an underscore matches underscores, not any character", async ({ page }) => {
    const name = uniqueName("Underscore");
    await createPet(page, name);

    await page.goto(`/pets?q=${encodeURIComponent(name)}`);
    await expect(page.getByText(name).first()).toBeVisible();

    // `e_s` is inside "Underscore" only if `_` is a wildcard.
    await page.goto("/pets?q=e_s");
    await expect(page.getByText(name)).toHaveCount(0);
  });

  /**
   * A backslash is LIKE's escape character, so it has to be escaped first.
   *
   * If it were escaped after `%`, the backslash added in front of a per cent
   * sign would itself be doubled and the pattern would go looking for a
   * literal backslash — neither what the user typed nor a wildcard.
   *
   * Unlike the two above, this one PASSED before the escaping existed: with
   * nothing escaped there is no order to get wrong. It is a guard against the
   * easy mistake in the fix rather than a reproduction of the defect, and
   * saying so here stops it being read as evidence it never was.
   */
  test("a backslash does not break the search", async ({ page }) => {
    const name = uniqueName("Backslash");
    await createPet(page, name);

    await page.goto("/pets?q=%5C");
    // No animal's name contains one, and the page must still render a result
    // list rather than an error.
    await expect(page.getByText(name)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});
