import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Collar tag lifecycle.
 *
 * Every test provisions its OWN pet through the sync API rather than reusing a
 * seeded one. The dev server's store is in-memory and reused between runs, and
 * a pet may only have one live tag — so sharing a fixture pet would make these
 * pass or fail depending on what an earlier run left behind.
 */

const ROLE_HEADER = "x-identipet-dev-role";
const STAFF = { [ROLE_HEADER]: "veterinary_staff" };
const ADMIN = { [ROLE_HEADER]: "administrator" };

async function viewAs(page: Page, role: "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

/** Creates an owner and a pet, returning the pet id. */
async function freshPet(request: APIRequestContext, label: string, name?: string): Promise<string> {
  const ownerRes = await request.post("/api/sync", {
    headers: STAFF,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Tag",
            middleName: "",
            lastName: label,
            contactNumber: "",
            email: "",
            addressLine: "",
            barangayId: "",
          },
        },
      ],
    },
  });
  const ownerId = (await ownerRes.json()).outcomes[0].entityId;

  const petRes = await request.post("/api/sync", {
    headers: STAFF,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "pet_draft",
          capturedAt: 1_756_000_000_001,
          payload: {
            ownerId,
            name: name ?? `Pet${label}`,
            species: "dog",
            breed: "",
            sex: "male",
            color: "",
            birthDate: "",
            distinguishingMarks: "",
          },
        },
      ],
    },
  });
  return (await petRes.json()).outcomes[0].entityId;
}

function label(testInfo: { testId: string }) {
  return `T${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-5)}${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

/**
 * Issues a tag straight onto a pet through the device route, returning the
 * one-time payload.
 *
 * The pet record no longer creates codes — collars come from Tag Storage — so
 * tests that need a pet holding a freshly issued, unverified tag get one the way
 * the field app would.
 *
 * That route allows thirty issues a minute PER ACCOUNT, and this file runs
 * once per browser project inside the same minute, alongside the device API
 * spec issuing as staff. So the calls are split between the two roles that may
 * issue — `as` — which keeps each account well inside the limit rather than
 * racing it.
 */
async function issueForPet(
  request: APIRequestContext,
  petId: string,
  as: typeof STAFF | typeof ADMIN = STAFF,
): Promise<string> {
  const res = await request.post("/api/tags/issue", { headers: as, data: { petId } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { payload: string }).payload;
}

test.describe("a pet's collar comes from storage", () => {
  test("the pet record creates no codes of its own", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await expect(page.getByRole("button", { name: "Issue a tag" })).toHaveCount(0);
    await expect(page.getByLabel("Link a tag from storage")).toBeVisible();
    await expect(
      page.getByText(
        "NFC tag writing requires the IdentiPet Android app or Chrome on Android over HTTPS.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Write new NFC tag" })).toHaveCount(0);
    await expect(page.locator("code").filter({ hasText: "identipet:v1:" })).toHaveCount(0);
  });

  test("a pet writer issues, reads back, and links in one button press", async ({
    page,
    request,
  }, testInfo) => {
    await page.addInitScript(() => {
      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener(type: string, handler: (event: unknown) => void) {
          this.handlers[type] = (this.handlers[type] ?? []).filter((item) => item !== handler);
        }
        async write(message: { records: { data: string }[] }) {
          const records = [
            {
              recordType: "text",
              encoding: "utf-8",
              data: new TextEncoder().encode(message.records[0]!.data),
            },
          ];
          setTimeout(() => {
            for (const handler of this.handlers.reading ?? []) handler({ message: { records } });
          }, 0);
        }
        async scan() {
          setTimeout(() => {
            for (const handler of this.handlers.reading ?? [])
              handler({ message: { records: [] } });
          }, 0);
        }
      }
      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });
    await viewAs(page, "veterinary_staff");
    const name = `PetWrite${label(testInfo)}`;
    const petId = await freshPet(request, label(testInfo), name);

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Write new NFC tag" }).click();
    await expect(
      page.getByText(new RegExp(`Ready: CDO-\\d{6} is active and linked to ${name}\\.`)),
    ).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("tag-label")).toHaveText(/^CDO-\d{6}$/);
  });

  test("a pet with a live tag is offered no second one", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));
    await issueForPet(request, petId, ADMIN);

    await page.goto(`/pets/${petId}`);
    // Not active until verified — an unverified tag may never have reached hardware.
    await expect(page.getByText("Issued, not verified")).toBeVisible();
    await expect(page.getByLabel("Link a tag from storage")).toHaveCount(0);
  });

  test("field personnel can neither link nor replace", async ({ page, request }, testInfo) => {
    const petId = await freshPet(request, label(testInfo));
    // A live tag, so a Replace button would be there to find if it leaked.
    await issueForPet(request, petId, ADMIN);
    await viewAs(page, "field_personnel");

    await page.goto(`/pets/${petId}`);
    await expect(page.getByLabel("Link a tag from storage")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Replace" })).toHaveCount(0);
  });
});

test.describe("verification", () => {
  test("the correct scanned code activates the tag", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    const payload = await issueForPet(request, petId);
    await page.goto(`/pets/${petId}`);

    await page.getByLabel("Scanned tag code").fill(payload);
    await page.getByRole("button", { name: "Confirm tag" }).click();

    await expect(page.getByText("Tag verified and active.")).toBeVisible();
    await expect(page.getByText("Active", { exact: true })).toBeVisible();
  });

  test("a different tag is refused", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    await issueForPet(request, petId);
    await page.goto(`/pets/${petId}`);

    await page.getByLabel("Scanned tag code").fill("identipet:v1:" + "0".repeat(32));
    await page.getByRole("button", { name: "Confirm tag" }).click();

    await expect(
      page.getByText("That is a different tag. Scan the one you just wrote."),
    ).toBeVisible();
    await expect(page.getByText("Issued, not verified")).toBeVisible();
  });

  test("accepts the payload however the reader cased it", async ({ page, request }, testInfo) => {
    /*
      QR's alphanumeric mode encodes uppercase only, and it is the mode a
      payload this short gets encoded in. The same normalisation the scan path
      uses now runs here, on the server: this used to depend on a regex in the
      browser stripping the prefix before the action ever saw it, which worked
      and put the rule in the one place a public endpoint cannot rely on.
    */
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    const payload = await issueForPet(request, petId);
    await page.goto(`/pets/${petId}`);

    await page.getByLabel("Scanned tag code").fill(payload.toUpperCase());
    await page.getByRole("button", { name: "Confirm tag" }).click();

    await expect(page.getByText("Tag verified and active.")).toBeVisible();
  });

  test("says a damaged code is damaged, not that it is a different tag", async ({
    page,
    request,
  }, testInfo) => {
    /*
      Two different problems with two different remedies. "That is a different
      tag" sends somebody holding the right collar to look for a second one
      that does not exist; what actually happened is that the read came back
      unreadable, and the answer is to scan again.
    */
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    await issueForPet(request, petId);
    await page.goto(`/pets/${petId}`);

    await page.getByLabel("Scanned tag code").fill("identipet:v1:not-a-token");
    await page.getByRole("button", { name: "Confirm tag" }).click();

    await expect(page.getByText(/identifier is damaged or invalid/)).toBeVisible();
    await expect(page.getByText("That is a different tag.")).toHaveCount(0);
    await expect(page.getByText("Issued, not verified")).toBeVisible();
  });
});

test.describe("the issued token actually resolves", () => {
  test("a freshly issued tag scans as known once verified", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    const payload = await issueForPet(request, petId, ADMIN);
    await page.goto(`/pets/${petId}`);

    await page.getByLabel("Scanned tag code").fill(payload);
    await page.getByRole("button", { name: "Confirm tag" }).click();
    await expect(page.getByText("Tag verified and active.")).toBeVisible();

    // End-to-end proof that only the hash is stored and lookup works: the
    // resolver never saw this plaintext until now.
    const res = await request.post("/api/scan/resolve", {
      headers: STAFF,
      data: { payload },
    });
    const body = await res.json();
    expect(body.result).toBe("known");
    expect(body.pet.petId).toBe(petId);
  });

  /*
    Found by actually issuing a tag and scanning it back against a live
    database, which no suite here had ever done before: a freshly issued,
    unverified tag reported "This tag was deactivated" — false, since nobody
    deactivated anything. `resolve_scan` correctly answers `inactive` for any
    non-active status, issued included, so the branch was reachable in theory
    the whole time; the message it produced was simply wrong, and nothing
    checked the WORDS on this specific path before now.
  */
  test("an issued but unverified tag says so, not that it was deactivated", async ({
    page,
    request,
  }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    const payload = await issueForPet(request, petId, ADMIN);
    await page.goto(`/pets/${petId}`);

    // Scanned before the verification step below is ever reached.
    const res = await request.post("/api/scan/resolve", {
      headers: STAFF,
      data: { payload },
    });
    const body = await res.json();

    expect(body.result).toBe("inactive");
    expect(body.detail).toMatch(/issued but not yet verified/i);
    expect(body.detail).not.toMatch(/deactivated/i);
  });

  test("a deactivated tag scans as inactive, not unknown", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    const payload = await issueForPet(request, petId, ADMIN);
    await page.goto(`/pets/${petId}`);

    await page.getByRole("button", { name: "Deactivate" }).click();
    await page.getByLabel(/Why\?/).fill("Collar was lost during a barangay sweep.");
    await page.getByRole("button", { name: "Confirm deactivation" }).click();
    await expect(page.getByText(/Tag deactivated/)).toBeVisible();

    // "inactive" is a different answer from "unknown": staff must be able to
    // tell a retired tag from one that was never registered.
    const res = await request.post("/api/scan/resolve", {
      headers: STAFF,
      data: { payload },
    });
    expect((await res.json()).result).toBe("inactive");
  });
});

/**
 * Writing a tag.
 *
 * New codes are created only from a blank tag on the scan screen, so that is
 * where writing is tested. Playwright has no NDEFReader, so the path runs
 * against an injected stub — the only way to assert WHAT gets written, which is
 * the part worth asserting: a tag written with the wrong record type, or with
 * anything beyond the opaque token, is a tag this system cannot resolve or must
 * not have produced.
 *
 * The "device without NFC" case that used to live here is gone with the pet
 * record's issue button: without NFC there is no blank tag to read, so the
 * writer is never reached. `app.spec.ts` covers what that device is told.
 */
test.describe("writing a tag", () => {
  /** A blank tag that records what it was asked to write. */
  async function stubRecordingBlankTag(page: Page) {
    await page.addInitScript(() => {
      const calls: unknown[] = [];
      (window as unknown as { __nfcWrites: unknown[] }).__nfcWrites = calls;

      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener(type: string, handler: (event: unknown) => void) {
          this.handlers[type] = (this.handlers[type] ?? []).filter((item) => item !== handler);
        }
        async write(message: unknown, options?: unknown) {
          calls.push({ message, options });
          const record = (message as { records: { data: string }[] }).records[0]!;
          setTimeout(() => {
            for (const handler of this.handlers.reading ?? []) {
              handler({
                message: {
                  records: [
                    {
                      recordType: "text",
                      encoding: "utf-8",
                      data: new TextEncoder().encode(record.data),
                    },
                  ],
                },
              });
            }
          }, 0);
        }
        async scan() {
          setTimeout(() => {
            for (const handler of this.handlers.reading ?? []) {
              handler({ message: { records: [] } });
            }
          }, 50);
        }
      }

      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });
  }

  test("writes the opaque code as a text record, and refuses to overwrite", async ({ page }) => {
    await stubRecordingBlankTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/scan");
    await page.getByRole("button", { name: "Write new tag" }).click();
    await expect(page.getByText(/Ready: CDO-\d{6} is active and ready to link\./)).toBeVisible();

    const writes = await page.evaluate(
      () => (window as unknown as { __nfcWrites: unknown[] }).__nfcWrites,
    );
    expect(writes).toHaveLength(1);

    const [{ message, options }] = writes as [
      {
        message: { records: { recordType: string; data: string }[] };
        options: { overwrite: boolean };
      },
    ];

    // A `text` record, because that is what the scan side reads first.
    expect(message.records).toHaveLength(1);
    expect(message.records[0].recordType).toBe("text");

    /*
      The token and NOTHING else — not the ID printed on the plastic, not a
      name. A tag answers any phone that comes near it, with no authentication.
    */
    expect(message.records[0].data).toMatch(/^identipet:v1:[0-9a-f]{32}$/);

    // Blank tags only: a tag that already carries data belongs to something.
    expect(options.overwrite).toBe(false);
  });

  /*
    Locking is not offered, and its absence is the assertion. Web NFC exposes
    `scan()` and `write()` and nothing else. Asserted word for word on two
    claims that are easy to soften into something untrue.
  */
  test("offers no way to lock a tag from a browser", async ({ page }) => {
    await stubRecordingBlankTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/scan");
    await expect(page.getByRole("button", { name: "Write new tag" })).toBeVisible();

    await expect(page.getByRole("button", { name: /lock/i })).toHaveCount(0);
  });
});

/**
 * Assigning a blank tag from the scan screen.
 *
 * The office buys empty tags, so the common act is "make this tag belong to
 * that animal" rather than "identify this animal". Starting from the tag is
 * the direction somebody holding one actually works in.
 *
 * The tests that matter here are the refusals. This puts a search over the
 * register — returning OWNER NAMES — on a screen field personnel open all day.
 */
test.describe("assigning a blank tag", () => {
  /** A Web NFC stand-in that presents a tag carrying no records at all. */
  async function stubBlankTag(page: Page) {
    await page.addInitScript(() => {
      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener(type: string, handler: (event: unknown) => void) {
          this.handlers[type] = (this.handlers[type] ?? []).filter((item) => item !== handler);
        }
        async write() {}
        async scan() {
          // A real blank NTAG215 reads as a message with no records.
          setTimeout(() => {
            for (const handler of this.handlers.reading ?? []) {
              handler({ message: { records: [] } });
            }
          }, 50);
        }
      }
      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });
  }

  test("a blank tag is reported as blank, not as a fault", async ({ page }) => {
    await stubBlankTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();

    await expect(page.getByText("This tag is blank")).toBeVisible();
    /*
      Not "unreadable". A blank tag is a new tag, and calling it a fault sends
      somebody hunting for a hardware problem that does not exist.
    */
    await expect(page.getByText("Unreadable tag")).toHaveCount(0);
  });

  test("staff are given the next free ID, and a pet is only optional", async ({ page }) => {
    await stubBlankTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();

    await expect(page.getByRole("button", { name: "Write ID to this tag" })).toBeVisible();
    await expect(page.getByTestId("stock-tag-id")).toHaveCount(0);
    const blankWriter = page.getByTestId("tag-writer-scan-blank-writer");
    await blankWriter.getByText("More options").click();
    await expect(blankWriter.locator("#scan-blank-writer-printed-id")).toBeVisible();
    await expect(blankWriter.locator("#scan-blank-writer-pet-search")).toBeVisible();
  });

  /*
    The refusal that matters. Field personnel do not hold `manage_tags`, and
    the control searches the register and shows owner names — on the one screen
    they open constantly.
  */
  test("field personnel are not offered it", async ({ page }) => {
    await stubBlankTag(page);
    await viewAs(page, "field_personnel");

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();

    await expect(page.getByText("This tag is blank")).toBeVisible();
    // Exact: the manual entry's own "Enter tag ID" heading is not the assign card.
    await expect(page.getByRole("heading", { name: "Tag ID", exact: true })).toHaveCount(0);
  });

  /**
   * A Web NFC stand-in for ONE physical tag that remembers what was written to
   * it — blank until written, then carrying that text record — across page
   * loads, as a real tag carried from the scan screen to a pet's record would.
   */
  async function stubOneRealTag(page: Page) {
    await page.addInitScript(() => {
      const KEY = "e2e-fake-tag-contents";
      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener(type: string, handler: (event: unknown) => void) {
          this.handlers[type] = (this.handlers[type] ?? []).filter((item) => item !== handler);
        }
        async write(message: { records: { data: string }[] }) {
          const payload = message.records[0]!.data;
          localStorage.setItem(KEY, payload);
          const records = [
            { recordType: "text", encoding: "utf-8", data: new TextEncoder().encode(payload) },
          ];
          setTimeout(() => {
            for (const handler of this.handlers.reading ?? []) handler({ message: { records } });
          }, 0);
        }
        async scan() {
          const stored = localStorage.getItem(KEY);
          setTimeout(() => {
            const records = stored
              ? [{ recordType: "text", encoding: "utf-8", data: new TextEncoder().encode(stored) }]
              : [];
            for (const handler of this.handlers.reading ?? []) handler({ message: { records } });
          }, 50);
        }
      }
      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });
  }

  /**
   * The whole stock lifecycle, in the order a desk does it: number a blank tag,
   * write it, read it back, and link it to an animal by the number on it.
   *
   * The refusal in the middle is the point of requiring a read-back. A number
   * copied from a card that never reached a chip must not become a collar.
   */
  test("a stock tag is written, confirmed by reading it back, then linked by its ID", async ({
    page,
  }, testInfo) => {
    await stubOneRealTag(page);
    await viewAs(page, "veterinary_staff");

    const petId = await freshPet(page.request, label(testInfo), `Stock${label(testInfo)}`);

    await page.goto("/tags");
    await page.getByRole("button", { name: "Write new tag" }).click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();
    await expect(
      page.getByText(new RegExp(`Ready: ${id} is active and ready to link`)),
    ).toBeVisible();

    await page.goto(`/pets/${petId}`);

    // Typed on a phone, in whatever case: normalised to the one ID.
    await page.getByLabel("Link a tag from storage").fill(id.toLowerCase());
    await page.getByRole("button", { name: "Link tag" }).click();
    await expect(page.getByText(`Tag ${id} linked.`)).toBeVisible();
    await expect(page.getByTestId("tag-label")).toHaveText(id);
  });

  test("an ID no tag carries is refused", async ({ page }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(page.request, label(testInfo), `NoSuch${label(testInfo)}`);

    await page.goto(`/pets/${petId}`);
    await page.getByLabel("Link a tag from storage").fill("CDO-999999");
    await page.getByRole("button", { name: "Link tag" }).click();

    await expect(page.getByText("No tag has that ID.", { exact: false })).toBeVisible();
  });

  test("tag storage lists a newly written stock tag as ready to link", async ({ page }) => {
    await stubOneRealTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/tags");
    await page.getByRole("button", { name: "Write new tag" }).click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();
    await expect(page.getByText(`Ready: ${id} is active and ready to link.`)).toBeVisible();

    await page.goto("/tags");
    const row = page.getByTestId("stock-tag").filter({ hasText: id });
    await expect(row).toBeVisible();
    // Write and read-back happened together; the stock tag is ready to link.
    await expect(row).toContainText("Ready to link");
  });

  /**
   * A generated ID changed by hand — for a collar pre-printed with its own
   * number — and the refusal that keeps a typed ID as trustworthy as a
   * generated one: no two tags may share it.
   */
  test.describe("copying a tag ID", () => {
    test.use({ permissions: ["clipboard-read", "clipboard-write"] });

    test("copies a linked tag ID to the clipboard", async ({ page }, testInfo) => {
      test.skip(
        testInfo.project.name !== "chromium",
        "Clipboard permissions are Chromium-only here.",
      );
      await stubOneRealTag(page);
      await viewAs(page, "veterinary_staff");
      const petId = await freshPet(page.request, label(testInfo));

      await page.goto("/tags");
      await page.getByRole("button", { name: "Write new tag" }).click();
      const idText = page.getByTestId("stock-tag-id");
      await expect(idText).toHaveText(/^CDO-\d{6}$/);
      const id = (await idText.textContent())!.trim();

      await page.goto(`/pets/${petId}`);
      await page.getByLabel("Link a tag from storage").fill(id);
      await page.getByRole("button", { name: "Link tag" }).click();
      await expect(page.getByTestId("tag-label")).toHaveText(id);
      await page.getByRole("button", { name: `Copy tag ID ${id}` }).click();
      await expect(page.getByRole("button", { name: `tag ID ${id} copied` })).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);
    });
  });

  test("a generated ID can be changed by hand, and one already taken is refused", async ({
    page,
  }, testInfo) => {
    await stubOneRealTag(page);
    await viewAs(page, "veterinary_staff");
    const chosen = `PRE-${label(testInfo)}`.toUpperCase();

    await page.goto("/tags");
    await page.getByRole("button", { name: "Write new tag" }).click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const generated = (await idText.textContent())!.trim();

    await page.getByTestId("tag-write-success").getByText("More options").click();
    await page
      .getByTestId("tag-write-success")
      .getByRole("button", { name: `Change ID of ${generated}` })
      .click();
    // Typed in lower case on a phone; stored as the one normalised ID.
    await page.getByLabel("New ID").fill(chosen.toLowerCase());
    await page.getByRole("button", { name: "Save ID", exact: true }).click();
    await expect(idText).toHaveText(chosen);

    await page.goto("/tags?pageSize=200");
    const renamed = page.getByTestId("stock-tag").filter({ hasText: chosen });
    // Exactly one: a rename that ADDED a tag rather than relabelling one would
    // leave two rows carrying this ID.
    await expect(renamed).toHaveCount(1);
    /*
      And that row no longer carries the number it was issued with.

      Asserted ON THE ROW rather than across the page, which is what this test
      used to do — `stock-tag` filtered by `generated`, expected to be empty —
      and why it was this suite's one reliably flaky test.

      `nextTagLabel()` hands out the LOWEST free number, deliberately, so the
      register has no gaps. The moment this test renames CDO-000007 that
      number is free again, and `fullyParallel` means a neighbouring spec
      scanning its own blank tag is handed exactly it, a second or two later,
      into the same in-memory store. The old assertion then fails on a row that
      belongs to another test and is completely correct.

      No test can own a claim about the global set of tags here. This one can
      own its own tag, which is the property that was actually being tested.
    */
    await expect(renamed).not.toContainText(generated);

    // A second blank tag cannot take the ID the first one now carries.
    await page.evaluate(() => localStorage.removeItem("e2e-fake-tag-contents"));
    await page.goto("/tags");
    await page.getByRole("button", { name: "Write new tag" }).click();
    await expect(page.getByTestId("stock-tag-id")).toHaveText(/^CDO-\d{6}$/);
    await page.getByTestId("tag-write-success").getByText("More options").click();
    await page
      .getByTestId("tag-write-success")
      .getByRole("button", { name: /^Change ID of CDO-/ })
      .click();
    await page.getByLabel("New ID").fill(chosen);
    await page.getByRole("button", { name: "Save ID", exact: true }).click();
    await expect(
      page.getByText("Another tag already has that ID.", { exact: false }),
    ).toBeVisible();
  });

  /** Existing chip data is protected, even when this register does not know it. */
  test("a tag with a code the register does not know cannot be reused", async ({ page }) => {
    await page.addInitScript(() => {
      const KEY = "e2e-fake-tag-contents";
      if (localStorage.getItem(KEY) === null) {
        // Well-formed, but issued by nothing this register knows.
        localStorage.setItem(KEY, `identipet:v1:${"ab".repeat(16)}`);
      }
      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener(type: string, handler: (event: unknown) => void) {
          this.handlers[type] = (this.handlers[type] ?? []).filter((item) => item !== handler);
        }
        async write(message: { records: { data: string }[] }, options?: { overwrite?: boolean }) {
          // A real tag that already carries data refuses a non-overwriting write.
          if (options?.overwrite === false && localStorage.getItem(KEY)) {
            throw new DOMException("The tag is not empty.", "NotSupportedError");
          }
          const payload = message.records[0]!.data;
          localStorage.setItem(KEY, payload);
          const records = [
            { recordType: "text", encoding: "utf-8", data: new TextEncoder().encode(payload) },
          ];
          setTimeout(() => {
            for (const handler of this.handlers.reading ?? []) handler({ message: { records } });
          }, 0);
        }
        async scan() {
          const stored = localStorage.getItem(KEY);
          setTimeout(() => {
            const records = stored
              ? [{ recordType: "text", encoding: "utf-8", data: new TextEncoder().encode(stored) }]
              : [];
            for (const handler of this.handlers.reading ?? []) handler({ message: { records } });
          }, 50);
        }
      }
      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });
    await viewAs(page, "veterinary_staff");

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    await expect(page.getByRole("heading", { name: "Tag not recognised" })).toBeVisible();

    await expect(page.getByRole("button", { name: /reuse|rewrite/i })).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("e2e-fake-tag-contents")))
      .toBe(`identipet:v1:${"ab".repeat(16)}`);
  });

  test("field personnel cannot reuse a nonblank unknown tag", async ({ page }) => {
    await page.addInitScript(() => {
      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener() {}
        async write() {}
        async scan() {
          setTimeout(() => {
            const data = new TextEncoder().encode(`identipet:v1:${"cd".repeat(16)}`);
            const records = [{ recordType: "text", encoding: "utf-8", data }];
            for (const handler of this.handlers.reading ?? []) handler({ message: { records } });
          }, 50);
        }
      }
      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });
    await viewAs(page, "field_personnel");

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    await expect(page.getByRole("heading", { name: "Tag not recognised" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reuse this tag" })).toHaveCount(0);
  });

  /**
   * Removing a tag from storage is a deactivation, not an erasure — the brief
   * rules out hard deletion — and explaining why is optional. An empty reason is
   * recorded as "no reason given" rather than left blank.
   */
  test("a tag can be removed from storage without giving a reason", async ({ page }) => {
    await stubOneRealTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/tags");
    await page.getByRole("button", { name: "Write new tag" }).click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();

    const row = page.getByTestId("stock-tag").filter({ hasText: id });
    await row.getByRole("button", { name: "Remove" }).click();

    // The reason is optional: removing with the box left empty is allowed.
    await expect(row.getByLabel(/Reason/)).toHaveValue("");
    await row.getByRole("button", { name: "Remove tag" }).click();
    await expect(page.getByTestId("stock-tag").filter({ hasText: id })).toHaveCount(0);
  });

  /**
   * Recycling a tag removed by mistake. It comes back with the same ID and the
   * same code — the chip was never touched — so a confirmed tag is ready to
   * link again and scans as a tag in storage, not as a deactivated one.
   */
  test("a removed tag can be restored to storage with the same ID", async ({ page }) => {
    await stubOneRealTag(page);
    await viewAs(page, "veterinary_staff");
    const id = await confirmedStockTag(page);

    await page.goto("/tags");
    const row = page.getByTestId("stock-tag").filter({ hasText: id });
    await row.getByRole("button", { name: "Remove" }).click();
    await row.getByLabel(/Reason/).fill("Put aside by mistake");
    await row.getByRole("button", { name: "Remove tag" }).click();

    await expect(page.getByTestId("stock-tag").filter({ hasText: id })).toHaveCount(0);
    await page.goto("/archive");

    const removed = page.getByTestId("removed-tag").filter({ hasText: id });
    await expect(removed).toContainText("Put aside by mistake");
    await removed.getByRole("button", { name: `Restore ${id}` }).click();
    await expect(page.getByTestId("removed-tag").filter({ hasText: id })).toHaveCount(0);

    await page.goto("/tags");
    const restored = page.getByTestId("stock-tag").filter({ hasText: id });
    await expect(restored).toContainText("Ready to link");

    await page.goto("/scan");
    await page.getByRole("button", { name: "Start NFC scan" }).click();
    await expect(page.getByRole("heading", { name: `Tag ${id}` })).toBeVisible();
    await expect(page.getByText("Not assigned", { exact: true })).toBeVisible();
  });

  /** A confirmed tag in storage — written and read back in one NFC hold. */
  async function confirmedStockTag(page: Page): Promise<string> {
    await page.goto("/tags");
    await page.getByRole("button", { name: "Write new tag" }).click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();
    await expect(
      page.getByText(new RegExp(`Ready: ${id} is active and ready to link`)),
    ).toBeVisible();
    return id;
  }

  /**
   * Replacing a pet's tag with one from storage: the old tag is retired with its
   * reason, the storage tag takes its place and points back at it, and nothing
   * returns to storage.
   */
  test("replacing a pet's tag uses a storage tag and retires the old one", async ({
    page,
    request,
  }, testInfo) => {
    await stubOneRealTag(page);
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));
    const original = await issueForPet(request, petId, ADMIN);
    const replacementId = await confirmedStockTag(page);

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Replace" }).click();

    /*
      Chosen from the list, which is the point of this control.

      It was a `<datalist>`, and this test asserted the `<option>` existed in
      the DOM — true, and no use to anybody: Chrome for Android draws a
      datalist with no affordance at all, so a clerk over a box of confirmed
      tags saw a plain text box and had to read the ID off the chip. Reported
      from a physical phone, which is the only place it shows. Asserted now
      through the control a person actually touches.
    */
    await page.getByRole("button", { name: "Show tags in storage" }).click();
    const storage = page.getByRole("listbox", { name: "Tags in storage" });
    await expect(storage.getByRole("option", { name: replacementId })).toBeVisible();
    await storage.getByRole("option", { name: replacementId }).click();
    await expect(page.getByLabel("Replacement tag from storage")).toHaveValue(replacementId);

    // Typed in lower case all the same: the ID normalises either way in.
    await page.getByLabel("Replacement tag from storage").fill(replacementId.toLowerCase());
    await page.getByLabel(/Why\?/).fill("Tag physically damaged and unreadable.");
    await page.getByRole("button", { name: "Replace tag" }).click();

    await expect(page.getByText(`Tag replaced with ${replacementId}.`)).toBeVisible();
    // The badge's own attribute: the text "Replaced" also matches the Replace button.
    await expect(page.locator('[data-tag-status="replaced"]')).toHaveCount(1);
    await expect(page.getByTestId("tag-label").filter({ hasText: replacementId })).toBeVisible();
    await expect(page.getByText("· replacement")).toBeVisible();
    await expect(page.getByText("Tag physically damaged and unreadable.")).toBeVisible();

    // The retired tag reports inactive rather than resolving the pet.
    const res = await request.post("/api/scan/resolve", {
      headers: STAFF,
      data: { payload: original },
    });
    expect((await res.json()).result).toBe("inactive");

    // And the storage tag is on the pet now, not waiting in storage.
    await page.goto("/tags");
    await expect(page.getByTestId("stock-tag").filter({ hasText: replacementId })).toHaveCount(0);
  });

  test("replacing needs a substantive reason and a tag that exists", async ({
    page,
    request,
  }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));
    await issueForPet(request, petId, ADMIN);

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Replace" }).click();
    await page.getByLabel("Replacement tag from storage").fill("CDO-999999");
    await page.getByLabel(/Why\?/).fill("broke");
    await page.getByRole("button", { name: "Replace tag" }).click();
    await expect(page.getByText(/at least 10 characters/)).toBeVisible();

    await page.getByLabel(/Why\?/).fill("Tag physically damaged and unreadable.");
    await page.getByRole("button", { name: "Replace tag" }).click();
    await expect(page.getByText("No tag has that ID.", { exact: false })).toBeVisible();
  });

  /**
   * The optional pet on the write card. Chosen before writing, linked only when
   * the tag is read back — the same rule as linking from a pet's record, so a
   * write that never reached the chip cannot become a collar.
   */
  test("a registered pet chosen while writing is linked when the tag is read back", async ({
    page,
  }, testInfo) => {
    await stubOneRealTag(page);
    await viewAs(page, "veterinary_staff");
    const name = `Chosen${label(testInfo)}`;
    const petId = await freshPet(page.request, label(testInfo), name);

    await page.goto("/scan");
    const directWriter = page.getByTestId("tag-writer-scan-direct-writer");
    await directWriter.getByText("More options").click();
    const idText = directWriter.getByTestId("stock-tag-id");
    await directWriter.locator("#scan-direct-writer-pet-search").fill(name);
    await page.getByRole("option", { name: new RegExp(name) }).click();
    await expect(page.getByTestId("chosen-pet")).toContainText(name);

    await directWriter.getByRole("button", { name: "Write new tag" }).click();
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();
    await expect(page.getByText(`Ready: ${id} is active and linked to ${name}.`)).toBeVisible();

    await page.goto(`/pets/${petId}`);
    await expect(page.getByTestId("tag-label")).toHaveText(id);
  });

  test("only registered pets without a live tag can be chosen", async ({
    page,
    request,
  }, testInfo) => {
    await stubBlankTag(page);
    await viewAs(page, "veterinary_staff");
    const name = `Tagged${label(testInfo)}`;
    const petId = await freshPet(request, label(testInfo), name);
    await issueForPet(request, petId, ADMIN);

    await page.goto("/scan");
    const directWriter = page.getByTestId("tag-writer-scan-direct-writer");
    await directWriter.getByText("More options").click();

    // Nothing is created from a typed name: an animal not in the register is not offered.
    const search = directWriter.locator("#scan-direct-writer-pet-search");
    await search.fill(`Unregistered${label(testInfo)}`);
    await expect(page.getByText(/No registered pet matches that/)).toBeVisible();

    await search.fill(name);
    const option = page.getByRole("option", { name: new RegExp(name) });
    await expect(option).toContainText("Already has a live tag");
    await expect(option).toHaveAttribute("aria-disabled", "true");
    // Forced: Playwright will not click a disabled option, which is the point.
    await option.click({ force: true });
    await expect(page.getByTestId("chosen-pet")).toHaveCount(0);
  });

  test("the pet list drops down before anything is typed", async ({ page }) => {
    await stubBlankTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/scan");
    const directWriter = page.getByTestId("tag-writer-scan-direct-writer");
    await directWriter.getByText("More options").click();

    await directWriter.getByRole("button", { name: "Show pets" }).click();
    const list = page.getByRole("listbox", { name: "Registered pets" });
    await expect(list).toBeVisible();
    // Scoped to the list: the development role switcher has options too.
    await expect(list.getByRole("option").first()).toBeVisible();
  });

  test("the Scan pet picker identifies the active option while focus stays in the input", async ({
    page,
  }) => {
    await stubBlankTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/scan");
    const writer = page.getByTestId("tag-writer-scan-direct-writer");
    await writer.getByText("More options").click();
    const input = writer.getByRole("combobox", { name: /Assign to a pet/ });
    await input.focus();
    const list = writer.getByRole("listbox", { name: "Registered pets" });
    await expect(list.getByRole("option").first()).toBeVisible();

    await input.press("ArrowDown");
    const first = list.getByRole("option", { selected: true });
    const optionId = await first.getAttribute("id");
    expect(optionId).toBeTruthy();
    await expect(input).toHaveAttribute("aria-activedescendant", optionId!);
    await expect(input).toBeFocused();

    await input.press("Escape");
    await expect(list).toBeHidden();
    await expect(input).not.toHaveAttribute("aria-activedescendant", /.+/);
  });

  test("field personnel cannot open tag storage", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/tags");

    await expect(page.getByText("You do not have access")).toBeVisible();
    await expect(page.getByTestId("stock-tag")).toHaveCount(0);
  });

  /**
   * Registering straight onto a confirmed tag from storage.
   *
   * Asserted from both ends: an unconfirmed tag is not offered at all, and once
   * chosen the tag is on the new animal's record and gone from storage.
   */
  test("registering a pet can put a confirmed tag from storage on its collar", async ({
    page,
  }, testInfo) => {
    await stubOneRealTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/tags");
    await page.getByRole("button", { name: "Write new tag" }).click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();
    await expect(
      page.getByText(new RegExp(`Ready: ${id} is active and ready to link`)),
    ).toBeVisible();

    await page.goto("/pets/new");
    await expect(page.locator(`#tagLabel option[value="${id}"]`)).toHaveCount(1);

    const name = `Collared${label(testInfo)}`;
    await page.goto("/pets/new");
    await page.getByLabel("Owner").click();
    await page.getByRole("listbox").getByRole("option").first().click();
    await page.getByLabel("Pet name").fill(name);
    await page.getByLabel("Species").selectOption("dog");
    await page.getByLabel("Sex").selectOption("male");
    await page.getByLabel("Collar tag (optional)").selectOption(id);
    await page.getByRole("button", { name: "Register pet" }).click();

    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByTestId("tag-label")).toHaveText(id);

    await page.goto("/tags");
    await expect(page.getByTestId("stock-tag").filter({ hasText: id })).toHaveCount(0);
  });
});
