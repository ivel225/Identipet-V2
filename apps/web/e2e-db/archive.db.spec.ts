import { test, expect, type APIRequestContext } from "@playwright/test";
import { ACCOUNTS, PASSWORD, statePath } from "./support/accounts";
import { createPet, uniqueName } from "./support/records";

/**
 * Soft archive, against PostgreSQL.
 *
 * "Use soft archive/deactivate and audited corrections rather than hard
 * deletion" is one of the brief's rules, and the schema takes it literally:
 * there is no DELETE policy anywhere on `owners` or `pets`, so the only way a
 * record leaves the register is by acquiring an `archived_at`.
 *
 * The SQL suites already prove the constraints — archiving without a reason is
 * rejected, `archived_by` is stamped on the transition and cleared on restore —
 * and the fixtures suite proves the screens. What neither covers is the chain
 * this file walks, because it crosses three subsystems and every link is
 * decided by the database:
 *
 *   archive a pet -> its live tag is revoked -> `resolve_scan` stops naming it
 *
 * A break anywhere along that chain leaves a collar in the world that still
 * opens a record the register says has been withdrawn, and nothing about the
 * archive screen would look wrong.
 */

async function bearer(request: APIRequestContext, role: keyof typeof ACCOUNTS): Promise<string> {
  const response = await request.post("/api/auth/token", {
    data: { grant: "password", email: ACCOUNTS[role].email, password: PASSWORD },
  });
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { accessToken: string }).accessToken;
}

test.describe("archiving an animal", () => {
  test.use({ storageState: statePath("administrator") });

  test("revokes its collar tag, so the tag stops resolving to it", async ({ page, request }) => {
    const name = uniqueName("Archivable");
    const petId = await createPet(page, name);

    // A tag on the collar. Issued through the API for the same reason the scan
    // spec does it: this test is about what happens to the tag afterwards, not
    // about the buttons that produce one.
    const issued = await request.post("/api/tags/issue", { data: { petId } });
    expect(issued.status(), await issued.text()).toBe(201);
    const { payload } = (await issued.json()) as { payload: string };

    /*
      Verified through the screen, because an ISSUED tag is not a live one.

      This matters for what the test can prove. `resolve_scan` answers
      `inactive` for any tag that is not `active`, so a test built on an issued
      tag would read `inactive` before the archive and `inactive` after it, and
      would pass with the deactivation deleted.
    */
    await page.goto(`/pets/${petId}`);
    await page.getByLabel("Scanned tag code").fill(payload);
    await page.getByRole("button", { name: "Confirm tag" }).click();
    await expect(page.getByText("Tag verified and active.")).toBeVisible();

    const token = await bearer(request, "veterinary_staff");
    const scan = async () => {
      const response = await request.post("/api/scan/resolve", {
        headers: { Authorization: `Bearer ${token}` },
        data: { payload },
      });
      expect(response.status()).toBe(200);
      return response;
    };

    /*
      It names the animal BEFORE the archive. Without this the assertions
      afterwards are satisfied by a tag that never resolved to anything — the
      shape a test takes once the thing it checks has quietly stopped
      happening.
    */
    const before = await scan();
    const beforeBody = await before.json();
    expect(beforeBody.result).toBe("known");
    expect(JSON.stringify(beforeBody)).toContain(name);

    await page.getByRole("button", { name: "Archive this pet" }).click();
    await page.getByLabel("Reason").fill("The household moved out of the city.");
    await page.getByRole("button", { name: "Archive", exact: true }).click();

    // The screen says the tag went with it.
    await expect(page.getByText(/collar tag deactivated/)).toBeVisible({ timeout: 15_000 });

    const after = await scan();
    const afterBody = await after.json();

    /*
      `inactive`, and precisely that — not merely "no longer known".

      The two failures are told apart by which word comes back. A revoked tag
      is `inactive`. A tag still ACTIVE on an archived animal is `unknown`,
      because `resolve_scan` refuses to name a withdrawn record. So asserting
      only "not known" would pass with the deactivation removed, protected by
      the archive branch instead of by the thing this test is about.
    */
    expect(afterBody.result).toBe("inactive");
    expect(JSON.stringify(afterBody)).not.toContain(name);
  });
});

test.describe("archiving a household", () => {
  test.use({ storageState: statePath("administrator") });

  /**
   * The referential guard, against the database that enforces the other half.
   *
   * `pets.owner_id` is `on delete restrict`, but nothing stops an UPDATE that
   * archives the household while its animals stay live — so the application
   * refuses it, and this is the check that the refusal is real rather than a
   * message. An archived household with live animals leaves those animals
   * attached to a record that appears in no list: findable by scan, with no
   * reachable owner behind it.
   */
  test("is refused while it still has registered animals", async ({ page }) => {
    const name = uniqueName("Attached");
    const petId = await createPet(page, name);

    /*
      Whichever household the pet form picked, read from the animal's own page
      rather than assumed. Naming a seeded owner here would make the test
      depend on the order of `seed.sql`, and on that owner having no other
      live animals — which the previous test in this file may already have
      changed.
    */
    await page.goto(`/pets/${petId}`);
    const href = await page.locator('a[href^="/owners/"]').first().getAttribute("href");
    expect(href, "the pet page does not link to its household").toBeTruthy();

    await page.goto(href!);
    await page.getByRole("button", { name: "Archive this owner" }).click();
    await page.getByLabel("Reason").fill("Attempting to archive a household that still has pets.");
    await page.getByRole("button", { name: "Archive", exact: true }).click();

    await expect(page.getByText(/still has \d+ registered animal/)).toBeVisible();
    // And nothing happened: the refusal is not a message over a completed write.
    await expect(page.getByText("This record is archived")).toHaveCount(0);
  });
});

test.describe("what the trail says about an archive", () => {
  test.use({ storageState: statePath("administrator") });

  /**
   * Archive and restore are both audited, and the restore carries forward WHY
   * the record had been put away.
   *
   * Restoring clears `archive_reason` — the SQL suite proves the column is
   * emptied — so if the entry did not record it, the answer to "why was this
   * household withdrawn for three weeks in September" would be gone from the
   * system entirely.
   */
  test("records the archive and the restore, with the reason", async ({ page }) => {
    const name = uniqueName("Roundtrip");
    const petId = await createPet(page, name);
    const reason = `Duplicate registration found during the ${Date.now()} audit.`;

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Archive this pet" }).click();
    await page.getByLabel("Reason").fill(reason);
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(page.getByText("This record is archived")).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Restore" }).click();
    await expect(page.getByText("This record is archived")).toHaveCount(0);

    await page.goto("/audit");

    const archived = page
      .getByTestId("audit-entry")
      .filter({ hasText: "Pet archived" })
      .filter({ hasText: reason })
      .first();
    await expect(archived).toBeVisible();

    /*
      The restore entry quotes the reason the record HAD been archived for,
      because the restore is what erases it from the record itself.
    */
    const restored = page
      .getByTestId("audit-entry")
      .filter({ hasText: "Pet restored" })
      .filter({ hasText: reason })
      .first();
    await expect(restored).toBeVisible();
  });
});

test.describe("archiving without the capability", () => {
  test.use({ storageState: statePath("field_personnel") });

  /**
   * Field personnel may register a household and may not withdraw one.
   *
   * Archiving removes a record from every list at once, so it sits behind
   * `edit_verified_records` rather than being available to anybody who can
   * create a record.
   *
   * ## What this test does and does not prove
   *
   * It proves the control is not OFFERED, and nothing more. Hiding a button is
   * not authorization, and this project says so repeatedly — so the refusal
   * itself is proven elsewhere and deliberately not restated here: `guard()` in
   * `app/actions/archive.ts` checks the capability on every call, the
   * `self-lockout` and `reports-capability` mutation entries cover that shape
   * of guard, and `check:db`'s policy matrix proves the database refuses the
   * write regardless of what the application decides.
   *
   * A Server Action cannot be invoked from a browser test without a live form,
   * so asserting the server's refusal from here would mean building one — a
   * test of the harness rather than of the rule. What is worth checking here is
   * that somebody who cannot do this is not shown a control that will fail.
   */
  test("is not offered the control", async ({ page }) => {
    await page.goto("/pets");
    await expect(page.getByRole("button", { name: /Archive this/ })).toHaveCount(0);
  });
});
