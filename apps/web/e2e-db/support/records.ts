import { expect, type Page } from "@playwright/test";

/**
 * Records created for one test, so a second run does not inherit the first's.
 *
 * This suite never resets the database — `playwright.db.config.ts` explains why
 * that is a deliberate trade — so every test has to tolerate the residue of the
 * runs before it. Two tag tests did not: they issued a tag on a seeded animal
 * "which has no live tag in the seed", which is true exactly once. The second
 * run got `409 This pet already has a live tag`, and the third would have too.
 *
 * A test that passes once and never again is the specific hazard that config
 * warns its reviewer to watch for, so the fix is a subject that cannot have
 * been touched before rather than a cleanup step that has to remember every
 * way a previous run might have ended.
 */

/**
 * A pet nothing else has ever seen, registered through the ordinary form.
 *
 * Through the form rather than by an insert, because everything in this suite
 * exists to run the real path: the form is a Server Action against
 * `pets_insert`, so a policy that refused staff this write would fail here
 * rather than being quietly stepped around by a privileged fixture.
 *
 * The owner is whichever household the select offers first. Which one it is
 * does not matter — the pet is the subject — and naming a seeded id here would
 * be one more thing to keep in step with `seed.sql`.
 *
 * @returns the new pet's id, read from the URL it redirects to.
 */
export async function createPet(page: Page, name: string): Promise<string> {
  await page.goto("/pets/new");
  /*
    The owner field is a combobox now, not a select, so "any owner" means open
    it and commit the first option. Scoped to the listbox because every
    `<option>` of every `<select>` on the page carries role="option" too —
    including the development role switcher in the header.
  */
  await page.getByLabel("Owner").click();
  await page.getByRole("listbox").getByRole("option").first().click();
  await page.getByLabel("Pet name").fill(name);
  await page.getByLabel("Species").selectOption("dog");
  // Sex is required: Male or Female, nothing preselected.
  await page.getByLabel("Sex").selectOption("male");
  await page.getByRole("button", { name: "Register pet" }).click();

  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page).toHaveURL(/\/pets\/[0-9a-f-]{36}$/);

  const id = new URL(page.url()).pathname.split("/").pop();
  // Asserted rather than assumed: an id read wrong turns every later step into
  // a 404 that reads as a permissions problem.
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  return id!;
}

/** A name no other run can collide with, since nothing here is cleaned up. */
export function uniqueName(prefix: string): string {
  return `${prefix}${Date.now()}`;
}

/**
 * A name no other run's name RESEMBLES, which is a stronger requirement.
 *
 * `uniqueName` appends a timestamp, and two timestamps taken minutes apart are
 * nearly the same string: `Duplicado1788613556016` and
 * `Duplicado1788613715852` share their prefix and most of their digits, so
 * pg_trgm scores them well above the duplicate threshold. Since this suite
 * never resets the database, the duplicate-warning tests began flagging their
 * own residue from previous runs — five matches where the test expected one.
 *
 * Random letters have no such structure. Two runs produce names that are
 * unique AND dissimilar, which is what a test about similarity needs.
 */
export function distinctName(prefix: string): string {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  let random = "";
  for (let i = 0; i < 10; i += 1) {
    random += letters[Math.floor(Math.random() * letters.length)];
  }

  /*
    The random part goes FIRST, and the prefix is cut to three letters.

    A shared prefix dominates a trigram score on its own: `SinsemejanzaAbc`
    and `SinsemejanzaXyz` have twelve characters in common, which is well past
    the duplicate threshold no matter what follows. Putting the label at the
    END and keeping it short leaves the leading trigrams — the bulk of them —
    random, so two runs' names are dissimilar as well as unequal. The label is
    still there because a register full of `Qwertyuiop` tells whoever is
    reading the residue nothing about which test made it.
  */
  const label = prefix.slice(0, 3);
  return `${random.charAt(0).toUpperCase()}${random.slice(1)}${label}`;
}
