import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

type Role = "administrator" | "veterinary_staff" | "field_personnel";

async function viewAs(page: Page, role: Role) {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

/**
 * Records created here live in the dev server's in-memory store, shared by all
 * tests in the run. Names are therefore made unique per test so parallel specs
 * cannot collide or make each other's search assertions flaky.
 */
function unique(prefix: string, testInfo: { testId: string }) {
  // Run-unique, not just test-unique: the dev server's in-memory store is
  // reused between runs, so a stable name would collide with a previous run.
  const run = Math.random().toString(36).slice(2, 8);
  return `${prefix}${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-6)}${run}`;
}

test.describe("owner registration", () => {
  test("creates an owner and lands on its record", async ({ page }, testInfo) => {
    const last = unique("Testowner", testInfo);

    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Rosario");
    await page.getByLabel("Last name").fill(last);
    await page.getByLabel("Contact number").fill("+63 917 555 0199");
    await page.getByRole("button", { name: "Create owner" }).click();

    await expect(page.getByRole("heading", { level: 1 })).toContainText(last);
    await expect(page).toHaveURL(/\/owners\/[0-9a-f-]{36}$/);
  });

  test("rejects a missing required field and says which one", async ({ page }) => {
    await page.goto("/owners/new");
    // Last name deliberately blank.
    await page.getByLabel("First name").fill("Rosario");
    await page.getByRole("button", { name: "Create owner" }).click();

    // .first() because Next renders its own role="alert" route announcer.
    await expect(page.getByRole("alert").first()).toContainText("Check the highlighted fields");
    await expect(page.getByText("Last name is required")).toBeVisible();
    // Still on the form, nothing created.
    await expect(page).toHaveURL(/\/owners\/new$/);
  });

  test("rejects a malformed contact number and email", async ({ page }) => {
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Rosario");
    await page.getByLabel("Last name").fill("Cruz");
    await page.getByLabel("Contact number").fill("abc");
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByRole("button", { name: "Create owner" }).click();

    await expect(
      page.getByText("Enter a valid contact number, e.g. +63 917 555 0101"),
    ).toBeVisible();
    await expect(page.getByText("Enter a valid email address")).toBeVisible();
  });

  test("field personnel create drafts, not verified records", async ({ page }, testInfo) => {
    await viewAs(page, "field_personnel");
    const last = unique("Fielddraft", testInfo);

    await page.goto("/owners/new");
    await expect(page.getByText(/saved as a draft/)).toBeVisible();

    await page.getByLabel("First name").fill("Benigno");
    await page.getByLabel("Last name").fill(last);
    await page.getByRole("button", { name: "Create owner" }).click();

    await expect(page.getByRole("heading", { level: 1 })).toContainText(last);
    await expect(page.getByText("Draft", { exact: true })).toBeVisible();
  });
});

test.describe("pet registration", () => {
  test("creates a pet against an existing owner", async ({ page }, testInfo) => {
    const name = unique("Testpet", testInfo);

    await page.goto("/pets/new");
    await page.getByLabel("Owner").selectOption({ index: 1 });
    await page.getByLabel("Pet name").fill(name);
    await page.getByLabel("Species").selectOption("dog");
    await page.getByLabel("Breed").fill("Aspin");
    await page.getByRole("button", { name: "Create pet" }).click();

    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page).toHaveURL(/\/pets\/[0-9a-f-]{36}$/);
  });

  test("refuses a future birth date", async ({ page }) => {
    await page.goto("/pets/new");
    await page.getByLabel("Owner").selectOption({ index: 1 });
    await page.getByLabel("Pet name").fill("Timelord");
    await page.getByLabel("Species").selectOption("cat");
    await page.getByLabel("Birth date").fill("2099-01-01");
    await page.getByRole("button", { name: "Create pet" }).click();

    await expect(page.getByText("Enter a real date that is not in the future")).toBeVisible();
  });

  test("requires a species", async ({ page }) => {
    await page.goto("/pets/new");
    await page.getByLabel("Owner").selectOption({ index: 1 });
    await page.getByLabel("Pet name").fill("Nameless");
    await page.getByRole("button", { name: "Create pet" }).click();

    // Target the error element, not the identically-worded placeholder option.
    await expect(page.locator("#species-error")).toHaveText("Select a species");
  });
});

test.describe("verified records are protected", () => {
  // Bantay is seeded as verified.
  const VERIFIED_PET = "/pets/d0000000-0000-4000-8000-000000000001/edit";

  test("field personnel cannot open the edit form for a verified record", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto(VERIFIED_PET);
    await expect(page.getByRole("heading", { name: "You do not have access" })).toBeVisible();
  });

  test("veterinary staff can", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto(VERIFIED_PET);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Edit Bantay");
  });

  test("field personnel are not offered an Edit control on a verified record", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/pets/d0000000-0000-4000-8000-000000000001");
    await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);
  });
});

test.describe("optimistic concurrency", () => {
  test("a stale save is refused instead of overwriting", async ({ page, context }, testInfo) => {
    const last = unique("Conflict", testInfo);

    // Create a record to fight over.
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Concurrent");
    await page.getByLabel("Last name").fill(last);
    await page.getByRole("button", { name: "Create owner" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(last);
    const url = page.url();

    // Two people open the same record at the same version.
    await page.goto(`${url}/edit`);
    const second = await context.newPage();
    await second.goto(`${url}/edit`);

    // The first save succeeds and bumps the version. Assert on the URL, not the
    // heading: "Edit <name>" and "<name>" both contain the name, so a heading
    // check cannot tell a successful save from a form that failed to submit.
    await second.getByLabel("Street address").fill("First writer wins");
    await second.getByRole("button", { name: "Save changes" }).click();
    await expect(second).toHaveURL(url);

    // The second save is now stale. It must be REFUSED, not merged.
    await page.getByLabel("Street address").fill("Second writer must not clobber");
    await page.getByRole("button", { name: "Save changes" }).click();

    await expect(page.getByText("This record changed while you were editing")).toBeVisible();
    await expect(page.getByText(/it is now version/)).toBeVisible();

    // And the first writer's value survived.
    await second.reload();
    await expect(second.getByText("First writer wins")).toBeVisible();
    // Stated as an absence too. "The first value is there" is also true of a
    // record that somehow ended up holding both, which would mean the refusal
    // was cosmetic and something was written anyway.
    await expect(second.getByText("Second writer must not clobber")).toHaveCount(0);
    await second.close();
  });

  test("the refusal leaves a way forward", async ({ page, context }, testInfo) => {
    /*
      A refusal with no second half is its own failure. The panel says to
      review the other version and save again, and offers a link to it — so
      following that advice has to actually work, and has to end with BOTH
      edits present rather than with the reapplied one winning the argument by
      arriving last. Nothing exercised the recovery path; the existing test
      stops at the warning, which is the moment the person's problem starts.
    */
    const last = unique("Redo", testInfo);

    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Reapply");
    await page.getByLabel("Last name").fill(last);
    await page.getByRole("button", { name: "Create owner" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(last);
    const url = page.url();

    await page.goto(`${url}/edit`);
    await page.getByLabel("Contact number").fill("+63 917 555 0011");

    const second = await context.newPage();
    await second.goto(`${url}/edit`);
    await second.getByLabel("Street address").fill("Saved first");
    await second.getByRole("button", { name: "Save changes" }).click();
    await expect(second).toHaveURL(url);
    await second.close();

    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("This record changed while you were editing")).toBeVisible();

    // The link the panel offers, then the same edit again.
    await page.getByRole("link", { name: "Open the current version" }).click();
    await expect(page).toHaveURL(url);
    await page.getByRole("link", { name: "Edit" }).click();
    await page.getByLabel("Contact number").fill("+63 917 555 0011");
    await page.getByRole("button", { name: "Save changes" }).click();

    await expect(page).toHaveURL(url);
    await expect(page.getByText("+63 917 555 0011")).toBeVisible();
    // The other person's edit is still there. Reapplying is not a second
    // chance to overwrite them.
    await expect(page.getByText("Saved first")).toBeVisible();
  });
});

/**
 * Typing to find a name in a long list.
 *
 * Eighty barangays, and a register of owners as long as the pilot. Both
 * dropdowns defeat the browser's own type-ahead for the same reason: it matches
 * from the START of the label, and every barangay is named "Barangay
 * something", so typing "carmen" moves nothing.
 *
 * The control stays a real `<select>`. That is deliberate rather than
 * conservative — it keeps the native picker on a phone, it keeps every
 * keyboard and screen-reader behaviour a select already has, and with no
 * JavaScript at all the field still works as the plain list it was.
 */
test.describe("finding an option by typing", () => {
  test("narrows eighty barangays to the one somebody meant", async ({ page }) => {
    await page.goto("/owners/new");

    const barangay = page.getByLabel("Barangay");
    await expect(barangay.locator("option")).toHaveCount(81); // 80 + the placeholder

    await page.getByLabel("Type part of the name").fill("carmen");

    await expect(page.getByText("1 of 80 match")).toBeVisible();
    await expect(barangay.locator("option")).toHaveCount(2);
  });

  test("finds a hyphenated name typed without the hyphen", async ({ page }) => {
    // "Camaman-an" is the official spelling; nobody types the hyphen.
    await page.goto("/owners/new");
    await page.getByLabel("Type part of the name").fill("camamanan");

    await expect(page.getByLabel("Barangay").locator("option")).toHaveCount(2);
    await expect(page.getByRole("option", { name: "Barangay Camaman-an" })).toBeAttached();
  });

  test("says so when nothing matches, and how to get back", async ({ page }) => {
    /*
      An empty select with no explanation reads as "the register is empty".
      The message has to say the list is still there.
    */
    await page.goto("/owners/new");
    await page.getByLabel("Type part of the name").fill("zzzz");

    await expect(page.getByText("No matches. Clear the box to see the whole list.")).toBeVisible();

    await page.getByLabel("Type part of the name").fill("");
    await expect(page.getByLabel("Barangay").locator("option")).toHaveCount(81);
  });

  test("never filters away the option already chosen", async ({ page }) => {
    /*
      The hazard of filtering a real form control rather than a listbox, and
      the reason this is a test rather than a comment.

      A `<select>` whose selected `<option>` is removed does not go blank — it
      falls to whichever option is now first. So somebody who picks Carmen,
      then types "lapasan" to check a different barangay exists, would have
      silently changed the household's barangay to Lapasan by looking. The form
      would submit that, and nothing on screen would have said anything.
    */
    await page.goto("/owners/new");

    const barangay = page.getByLabel("Barangay");
    await barangay.selectOption({ label: "Barangay Carmen" });
    const chosen = await barangay.inputValue();

    await page.getByLabel("Type part of the name").fill("lapasan");

    // Carmen is still selected — captured BEFORE filtering, because comparing
    // the value to itself afterwards is a tautology that passes either way.
    expect(await barangay.inputValue()).toBe(chosen);
    const selectedLabel = await barangay.evaluate(
      (el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent,
    );
    expect(selectedLabel).toBe("Barangay Carmen");
  });

  test("is offered on the owner list too, which grows with the register", async ({ page }) => {
    await page.goto("/pets/new");

    const owners = page.getByLabel("Owner");
    const before = await owners.locator("option").count();

    await page.getByLabel("Type part of the name").fill("aquino");

    await expect(owners.locator("option")).not.toHaveCount(before);
    const labels = await owners.locator("option").allTextContents();
    for (const label of labels.filter((l) => l !== "Select the owner")) {
      expect(label.toLowerCase()).toContain("aquino");
    }
  });

  test("does not submit the filter box as part of the form", async ({ page }) => {
    // It narrows what is on screen and decides nothing. A stray field arriving
    // at a Server Action is how a form grows a value nobody validates.
    await page.goto("/owners/new");

    await expect(page.getByLabel("Type part of the name")).not.toHaveAttribute("name", /.+/);
  });
});
