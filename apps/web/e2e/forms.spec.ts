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

/**
 * Picks the first option out of a combobox field.
 *
 * These tests only need "some owner", which `selectOption({ index: 1 })` used
 * to say in one line. A combobox has no options until it is opened, so the
 * equivalent is: focus it, and commit whatever comes first.
 */
async function chooseFromCombo(page: Page, label: string) {
  // Not `exact`: the label carries a required marker or "(optional)", so the
  // accessible name is never the bare word. It is unambiguous again now that
  // the separate filter box is gone and the listbox carries no name of its own.
  await page.getByLabel(label).click();
  // Scoped to the listbox: every `<option>` of every `<select>` on the page
  // carries role="option" too, including the development role switcher in the
  // header, so an unscoped query picks the wrong control entirely.
  await page.getByRole("listbox").getByRole("option").first().click();
}

test.describe("owner registration", () => {
  test("creates an owner and lands on its record", async ({ page }, testInfo) => {
    const last = unique("Testowner", testInfo);

    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Rosario");
    await page.getByLabel("Last name").fill(last);
    await page.getByLabel("Contact number").fill("+63 917 555 0199");
    await page.getByRole("button", { name: "Register owner" }).click();

    await expect(page.getByRole("heading", { level: 1 })).toContainText(last);
    await expect(page).toHaveURL(/\/owners\/[0-9a-f-]{36}$/);
  });

  test("rejects a missing required field and says which one", async ({ page }) => {
    await page.goto("/owners/new");
    // Last name deliberately blank.
    await page.getByLabel("First name").fill("Rosario");
    await page.getByRole("button", { name: "Register owner" }).click();

    // .first() because Next renders its own role="alert" route announcer.
    await expect(page.getByRole("alert").first()).toContainText("Check the highlighted fields");
    await expect(page.getByText("Last name is required")).toBeVisible();
    // Still on the form, nothing created.
    await expect(page).toHaveURL(/\/owners\/new$/);
  });

  /*
    A refusal must not cost somebody what they typed.

    React 19 resets a form after its Server Action finishes, whatever the
    result, so every refused submission used to hand back an empty form —
    reported as "when there is an error all the input will be gone". The
    refusal above proves the error is shown; these prove the work survives it.
  */
  test("keeps what was typed when a submission is refused", async ({ page }, testInfo) => {
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Rosario");
    await page.getByLabel("Middle name").fill("Dela");
    await page.getByLabel("Contact number").fill("+63 917 555 0199");
    await page.getByLabel("Street address").fill("12 Max Suniel Street");
    // Last name deliberately blank, so the server refuses.
    await page.getByRole("button", { name: "Register owner" }).click();

    await expect(page.getByText("Last name is required")).toBeVisible();

    await expect(page.getByLabel("First name")).toHaveValue("Rosario");
    await expect(page.getByLabel("Middle name")).toHaveValue("Dela");
    await expect(page.getByLabel("Contact number")).toHaveValue("+63 917 555 0199");
    await expect(page.getByLabel("Street address")).toHaveValue("12 Max Suniel Street");

    // And correcting the one field is enough to save — nothing to retype.
    // Unique, so the duplicate-household check has nothing to stop it on.
    await page.getByLabel("Last name").fill(unique("Kept", testInfo));
    await page.getByRole("button", { name: "Register owner" }).click();
    await expect(page).toHaveURL(/\/owners\/[0-9a-f-]{36}$/);
  });

  test("an edit that is refused keeps the edit instead of restoring the record", async ({
    page,
  }, testInfo) => {
    /*
      The worse half of the bug. On an edit the reset did not clear the form —
      it put the STORED values back, so a correction to one field silently
      disappeared when another field was rejected.
    */
    const last = unique("Keepedit", testInfo);

    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Original");
    await page.getByLabel("Last name").fill(last);
    await page.getByRole("button", { name: "Register owner" }).click();
    await expect(page).toHaveURL(/\/owners\/[0-9a-f-]{36}$/);

    await page.goto(`${page.url()}/edit`);
    await page.getByLabel("First name").fill("Corrected");
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByRole("button", { name: "Save changes" }).click();

    await expect(page.getByText("Enter a valid email address")).toBeVisible();
    await expect(page.getByLabel("First name")).toHaveValue("Corrected");
    await expect(page.getByLabel("Email")).toHaveValue("not-an-email");
  });

  test("rejects a malformed contact number and email", async ({ page }) => {
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Rosario");
    await page.getByLabel("Last name").fill("Cruz");
    await page.getByLabel("Contact number").fill("abc");
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByRole("button", { name: "Register owner" }).click();

    await expect(
      page.getByText("Enter a valid contact number, e.g. +63 917 555 0101"),
    ).toBeVisible();
    await expect(page.getByText("Enter a valid email address")).toBeVisible();
  });

  test("field personnel cannot open either registration page", async ({ page }) => {
    await viewAs(page, "field_personnel");

    for (const resource of ["owners", "pets"]) {
      const label = resource === "owners" ? "Register owner" : "Register pet";
      await page.goto("/" + resource);
      await expect(page.getByRole("link", { name: label })).toHaveCount(0);
      await page.goto("/" + resource + "/new");
      await expect(page.getByRole("heading", { name: "You do not have access" })).toBeVisible();
      await expect(page.getByRole("button", { name: label })).toHaveCount(0);
    }
  });
});

test.describe("pet registration", () => {
  test("creates a pet against an existing owner", async ({ page }, testInfo) => {
    const name = unique("Testpet", testInfo);

    await page.goto("/pets/new");
    await chooseFromCombo(page, "Owner");
    await page.getByLabel("Pet name").fill(name);
    await page.getByLabel("Species").selectOption("dog");
    await page.getByLabel("Breed").fill("Aspin");
    await page.getByLabel("Sex").selectOption("female");
    await page.getByRole("button", { name: "Register pet" }).click();

    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page).toHaveURL(/\/pets\/[0-9a-f-]{36}$/);
  });

  test("offers only Male or Female, with nothing chosen, and requires one", async ({ page }) => {
    await page.goto("/pets/new");
    const sex = page.getByLabel("Sex");
    await expect(sex).toHaveValue("");
    await expect(sex.getByRole("option")).toHaveText(["Choose…", "Male", "Female"]);

    await chooseFromCombo(page, "Owner");
    await page.getByLabel("Pet name").fill("Undecided");
    await page.getByLabel("Species").selectOption("dog");
    await page.getByRole("button", { name: "Register pet" }).click();

    await expect(page.locator("#sex-error")).toHaveText("Choose Male or Female.");
  });

  test("refuses a future birth date", async ({ page }) => {
    await page.goto("/pets/new");
    await chooseFromCombo(page, "Owner");
    await page.getByLabel("Pet name").fill("Timelord");
    await page.getByLabel("Species").selectOption("cat");
    await page.getByLabel("Sex").selectOption("male");
    await page.getByLabel("Birth date").fill("2099-01-01");
    await page.getByRole("button", { name: "Register pet" }).click();

    await expect(page.getByText("Enter a real date that is not in the future")).toBeVisible();
  });

  test("requires a species", async ({ page }) => {
    await page.goto("/pets/new");
    await chooseFromCombo(page, "Owner");
    await page.getByLabel("Pet name").fill("Nameless");
    await page.getByRole("button", { name: "Register pet" }).click();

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
    await page.getByRole("button", { name: "Register owner" }).click();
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
    await page.getByRole("button", { name: "Register owner" }).click();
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
 * Typing straight into the dropdown.
 *
 * Eighty barangays, and an owner list as long as the register. Both defeat the
 * browser's own type-ahead for the same reason: a `<select>` matches from the
 * START of the label, and every barangay is named "Barangay something", so
 * typing "carmen" moves nothing.
 *
 * This began as a separate filter box above the select. It worked and it was
 * the wrong shape — two controls and two tab stops for one decision, and the
 * field you typed into was not the field holding the answer. It is one control
 * now: a combobox you type into directly.
 */
test.describe("typing into the dropdown", () => {
  test("narrows eighty barangays to the one somebody meant", async ({ page }) => {
    await page.goto("/owners/new");

    await page.getByLabel("Barangay").fill("carmen");

    const list = page.getByRole("listbox");
    await expect(list.getByRole("option")).toHaveCount(1);
    await expect(list.getByRole("option", { name: "Barangay Carmen" })).toBeVisible();
    await expect(page.getByText("1 of 80 match")).toBeVisible();
  });

  test("finds a hyphenated name typed without the hyphen", async ({ page }) => {
    // "Camaman-an" is the official spelling; nobody types the hyphen.
    await page.goto("/owners/new");
    await page.getByLabel("Barangay").fill("camamanan");

    await expect(
      page.getByRole("listbox").getByRole("option", { name: "Barangay Camaman-an" }),
    ).toBeVisible();
  });

  test("submits the id, never what was typed", async ({ page }) => {
    /*
      The distinction the whole control rests on. Owner labels are not unique —
      the fixtures hold two households called Carmela Aquino — so a name
      resolved on the server would be a guess between real people.
    */
    await page.goto("/owners/new");
    await page.getByLabel("Barangay").fill("carmen");
    await page.getByRole("listbox").getByRole("option", { name: "Barangay Carmen" }).click();

    await expect(page.getByLabel("Barangay")).toHaveValue("Barangay Carmen");
    const submitted = await page.locator('input[type="hidden"][name="barangayId"]').inputValue();
    expect(submitted).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("is operable from the keyboard alone", async ({ page }) => {
    // Arrow to move, Enter to commit. A combobox that needs a mouse is a
    // dropdown that got worse.
    await page.goto("/owners/new");

    const barangay = page.getByLabel("Barangay");
    await barangay.fill("lapasan");
    await barangay.press("ArrowDown");
    await barangay.press("Enter");

    await expect(barangay).toHaveValue("Barangay Lapasan");
    await expect(page.getByRole("listbox")).toHaveCount(0);
  });

  test("does not swallow Enter when there is nothing to commit", async ({ page }, testInfo) => {
    /*
      A combobox that eats Enter unconditionally is a form nobody can submit
      from the keyboard. With the list closed, Enter belongs to the form.
    */
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Keyboard");
    await page.getByLabel("Last name").fill(unique("Submit", testInfo));
    await page.getByLabel("Last name").press("Enter");

    await expect(page.getByRole("heading", { level: 1 })).toContainText("Keyboard");
  });

  test("puts the chosen name back when a half-typed one is abandoned", async ({ page }) => {
    /*
      Otherwise the box keeps "carm" sitting above a hidden input holding a
      different household, and the form reads as though the fragment were the
      answer. What is on screen and what will be submitted have to agree.
    */
    await page.goto("/owners/new");

    const barangay = page.getByLabel("Barangay");
    await barangay.fill("carmen");
    await page.getByRole("listbox").getByRole("option", { name: "Barangay Carmen" }).click();

    await barangay.fill("lapas");
    await page.getByLabel("First name").click();

    await expect(barangay).toHaveValue("Barangay Carmen");
  });

  test("clearing the box clears the choice", async ({ page }) => {
    // A field that looks empty and still submits a household is the same lie
    // as a stale fragment.
    await page.goto("/owners/new");

    const barangay = page.getByLabel("Barangay");
    await barangay.fill("carmen");
    await page.getByRole("listbox").getByRole("option", { name: "Barangay Carmen" }).click();
    await barangay.fill("");

    await expect(page.locator('input[type="hidden"][name="barangayId"]')).toHaveValue("");
  });

  test("says so when nothing matches", async ({ page }) => {
    await page.goto("/owners/new");
    await page.getByLabel("Barangay").fill("zzzz");

    await expect(page.getByText("No matches. Clear the box to see the whole list.")).toBeVisible();
  });

  test("is offered on the owner list too, which grows with the register", async ({ page }) => {
    await page.goto("/pets/new");
    await page.getByLabel("Owner").fill("aquino");

    const options = page.getByRole("listbox").getByRole("option");
    await expect
      .poll(async () => {
        const labels = await options.allTextContents();
        return labels.length > 0 && labels.every((label) => /aquino/i.test(label));
      })
      .toBe(true);
  });
});

/*
  The duplicate check, before the household exists — the same check the field
  app makes before queueing one. It used to surface only on the record page,
  after the second record had been made.
*/
test.describe("registering a household that may already exist", () => {
  test("holds it back, names the match, and saves only when told it is different", async ({
    page,
    request,
  }, testInfo) => {
    const last = unique("Twice", testInfo);
    const first = await request.post("/api/sync", {
      headers: { "x-identipet-dev-role": "veterinary_staff" },
      data: {
        operations: [
          {
            clientOperationId: crypto.randomUUID(),
            entity: "owner_draft",
            capturedAt: 1_756_000_000_000,
            payload: {
              firstName: "Ligaya",
              middleName: "",
              lastName: last,
              contactNumber: "",
              email: "",
              addressLine: "",
              barangayId: "",
            },
          },
        ],
      },
    });
    const existingId = (await first.json()).outcomes[0].entityId as string;

    await viewAs(page, "veterinary_staff");
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Ligaya");
    await page.getByLabel("Last name").fill(last);
    await page.getByRole("button", { name: "Register owner" }).click();

    const warning = page.getByTestId("duplicate-warning");
    await expect(warning).toBeVisible();
    await expect(warning.getByRole("link", { name: new RegExp(last) })).toHaveAttribute(
      "href",
      `/owners/${existingId}`,
    );
    await expect(page).toHaveURL(/\/owners\/new$/);

    await warning.getByLabel("Not the same household — save anyway").check();
    await page.getByRole("button", { name: "Register owner" }).click();
    await expect(page).toHaveURL(/\/owners\/[0-9a-f-]{36}$/);
    expect(page.url()).not.toContain(existingId);
  });
});

/*
  "Discard changes?" before leaving a form with typed input — the field app's
  rule, on the website. Dismissing keeps the person on the form with what they
  typed; accepting leaves.
*/
test.describe("leaving a form with unsaved input", () => {
  test("asks first, and stays when told to", async ({ page }) => {
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Halfway");

    let asked = "";
    page.once("dialog", async (dialog) => {
      asked = dialog.message();
      await dialog.dismiss();
    });
    await page.getByRole("link", { name: "Cancel" }).click();

    expect(asked).toContain("Discard changes?");
    expect(asked).toContain("has not been saved");
    await expect(page).toHaveURL(/\/owners\/new$/);
    await expect(page.getByLabel("First name")).toHaveValue("Halfway");

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/owners$/);
  });

  test("does not ask about an untouched form", async ({ page }) => {
    await page.goto("/owners/new");
    let asked = false;
    page.once("dialog", async (dialog) => {
      asked = true;
      await dialog.dismiss();
    });
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/owners$/);
    expect(asked).toBe(false);
  });
});
