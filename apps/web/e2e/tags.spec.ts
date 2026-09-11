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
            sex: "unknown",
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
 * Reads the one-time payload the issue step reveals.
 *
 * `previous` matters: after a replacement the old payload is still on screen
 * for a moment, so waiting only for "a code element is visible" returns the
 * stale value and the test compares a payload against itself.
 */
async function readIssuedPayload(page: Page, previous?: string): Promise<string> {
  const code = page.locator("code").filter({ hasText: "identipet:v1:" });
  await expect(code).toBeVisible();
  if (previous) await expect(code).not.toHaveText(previous);
  return ((await code.textContent()) ?? "").trim();
}

test.describe("issuing", () => {
  test("reveals the payload exactly once and marks the tag unverified", async ({
    page,
    request,
  }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();

    const payload = await readIssuedPayload(page);
    expect(payload).toMatch(/^identipet:v1:[0-9a-f]{32}$/);
    await expect(page.getByText("Write this to the tag now")).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy payload" })).toBeVisible();

    // Not active until verified — an unverified tag may never have reached
    // hardware.
    await expect(page.getByText("Issued, not verified")).toBeVisible();

    // Reloading must NOT show it again.
    await page.reload();
    await expect(page.getByText("Write this to the tag now")).toHaveCount(0);
    await expect(page.locator("code").filter({ hasText: "identipet:v1:" })).toHaveCount(0);
  });

  test("refuses a second live tag on the same pet", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    await readIssuedPayload(page);

    // The control is gone once a tag is live.
    await expect(page.getByRole("button", { name: "Issue a tag" })).toHaveCount(0);
  });

  test("field personnel cannot issue", async ({ page, request }, testInfo) => {
    const petId = await freshPet(request, label(testInfo));
    await viewAs(page, "field_personnel");

    await page.goto(`/pets/${petId}`);
    await expect(page.getByRole("button", { name: "Issue a tag" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Replace" })).toHaveCount(0);
  });
});

test.describe("verification", () => {
  test("the correct scanned code activates the tag", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    const payload = await readIssuedPayload(page);

    await page.getByLabel("Scanned tag code").fill(payload);
    await page.getByRole("button", { name: "Verify" }).click();

    await expect(page.getByText("Tag verified and active.")).toBeVisible();
    await expect(page.getByText("Active", { exact: true })).toBeVisible();
  });

  test("a different tag is refused", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    await readIssuedPayload(page);

    await page.getByLabel("Scanned tag code").fill("identipet:v1:" + "0".repeat(32));
    await page.getByRole("button", { name: "Verify" }).click();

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

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    const payload = await readIssuedPayload(page);

    await page.getByLabel("Scanned tag code").fill(payload.toUpperCase());
    await page.getByRole("button", { name: "Verify" }).click();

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

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    await readIssuedPayload(page);

    await page.getByLabel("Scanned tag code").fill("identipet:v1:not-a-token");
    await page.getByRole("button", { name: "Verify" }).click();

    await expect(page.getByText(/identifier is damaged or invalid/)).toBeVisible();
    await expect(page.getByText("That is a different tag.")).toHaveCount(0);
    await expect(page.getByText("Issued, not verified")).toBeVisible();
  });
});

test.describe("the issued token actually resolves", () => {
  test("a freshly issued tag scans as known once verified", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    const payload = await readIssuedPayload(page);

    await page.getByLabel("Scanned tag code").fill(payload);
    await page.getByRole("button", { name: "Verify" }).click();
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

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    const payload = await readIssuedPayload(page);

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

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    const payload = await readIssuedPayload(page);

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

test.describe("replacement", () => {
  test("retires the old tag, issues a new one, and keeps the chain", async ({
    page,
    request,
  }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    const original = await readIssuedPayload(page);

    await page.getByRole("button", { name: "Replace" }).click();
    await page.getByLabel(/Why\?/).fill("Tag physically damaged and unreadable.");
    await page.getByRole("button", { name: "Issue replacement" }).click();

    const replacement = await readIssuedPayload(page, original);
    expect(replacement).not.toBe(original);

    // Both tags remain in the history: one replaced, one awaiting verification.
    // Exact: the adjacent "Replace"/"Deactivate" controls concatenate to
    // "ReplaceDeactivate", which contains "replaced" case-insensitively.
    await expect(page.getByText("Replaced", { exact: true })).toBeVisible();
    await expect(page.getByText("Issued, not verified")).toBeVisible();
    await expect(page.getByText("· replacement")).toBeVisible();
    await expect(page.getByText("Tag physically damaged and unreadable.")).toBeVisible();

    // The retired tag now reports inactive rather than resolving the pet.
    const res = await request.post("/api/scan/resolve", {
      headers: STAFF,
      data: { payload: original },
    });
    expect((await res.json()).result).toBe("inactive");
  });

  test("requires a substantive reason", async ({ page, request }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    await readIssuedPayload(page);

    await page.getByRole("button", { name: "Replace" }).click();
    await page.getByLabel(/Why\?/).fill("broke");
    await page.getByRole("button", { name: "Issue replacement" }).click();

    await expect(page.getByText(/at least 10 characters/)).toBeVisible();
  });
});

/**
 * Writing the payload onto a blank tag.
 *
 * The office buys empty NTAG215s, so provisioning one is part of the product
 * rather than something staff do in another app. Playwright has no NDEFReader,
 * so the supported path is exercised against an injected stub — which is the
 * only way to assert WHAT gets written, and that is the part worth asserting:
 * a tag written with the wrong record type, or with anything beyond the opaque
 * token, is a tag this system cannot resolve or must not have produced.
 */
test.describe("writing a tag", () => {
  /** A stand-in for Web NFC that records what it was asked to write. */
  async function stubNfc(page: Page) {
    await page.addInitScript(() => {
      const calls: unknown[] = [];
      (window as unknown as { __nfcWrites: unknown[] }).__nfcWrites = calls;

      class FakeNDEFReader {
        async scan() {}
        async write(message: unknown, options?: unknown) {
          calls.push({ message, options });
        }
        addEventListener() {}
        removeEventListener() {}
      }

      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });
  }

  test("a device without NFC is told so, and offered no button", async ({ page }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(page.request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    await readIssuedPayload(page);

    // Playwright ships no NDEFReader, so this is the real unsupported path.
    await expect(page.getByText("This device cannot write tags")).toBeVisible();
    await expect(page.getByRole("button", { name: "Write to tag" })).toHaveCount(0);
  });

  test("writes the issued payload as a text record, and refuses to overwrite", async ({
    page,
  }, testInfo) => {
    await stubNfc(page);
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(page.request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    const payload = await readIssuedPayload(page);

    await page.getByRole("button", { name: "Write to tag" }).click();
    await expect(page.getByText("Written.")).toBeVisible();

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

    /*
      A `text` record, because that is what the scan side reads first. Writing
      any other record type produces a tag that reads as unregistered — which
      looks exactly like faulty hardware.
    */
    expect(message.records).toHaveLength(1);
    expect(message.records[0].recordType).toBe("text");
    expect(message.records[0].data).toBe(payload);

    /*
      The token and NOTHING else. A tag answers any phone that comes near it,
      with no authentication, so anything identifying written here is readable
      by whoever picks up a lost collar.
    */
    expect(message.records[0].data).toMatch(/^identipet:v1:[0-9a-f]{32}$/);

    // Blank tags only: a tag that already carries data belongs to something.
    expect(options.overwrite).toBe(false);
  });

  /*
    Locking is not offered here, and its absence is the assertion.

    Web NFC exposes `scan()` and `write()` and nothing else — no call to make a
    tag read-only, and no raw access to the lock bytes. A button implying
    otherwise would be a promise the platform cannot keep.

    The line is asserted WORD FOR WORD on two claims, because both are easy to
    soften into something untrue. A tag written here can be rewritten by anyone
    with a phone, and locking is not built anywhere yet — an earlier draft said
    it "needs the field app", which sends somebody off to use a feature that
    does not exist.
  */
  test("says plainly that a browser cannot lock a tag", async ({ page }, testInfo) => {
    await stubNfc(page);
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(page.request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    await readIssuedPayload(page);

    await expect(page.getByText(/does not lock the tag/i)).toBeVisible();
    await expect(page.getByText(/rewritten by any phone/i)).toBeVisible();
    await expect(page.getByText(/not built yet/i)).toBeVisible();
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
        removeEventListener() {}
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

  test("staff are given the next free ID, and asked for nothing else", async ({ page }) => {
    await stubBlankTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();

    await expect(page.getByRole("heading", { name: "Tag ID" })).toBeVisible();
    await expect(page.getByTestId("stock-tag-id")).toHaveText(/^CDO-\d{6}$/);
    await expect(page.getByRole("button", { name: "Write to tag" })).toBeVisible();
    // Generated, not typed: no label field and no pet search on this card.
    await expect(page.getByLabel("Search pets by name, breed or markings")).toHaveCount(0);
    await expect(page.getByLabel(/Label printed on the collar/)).toHaveCount(0);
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
    await expect(page.getByRole("heading", { name: "Tag ID" })).toHaveCount(0);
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
        removeEventListener() {}
        async write(message: { records: { data: string }[] }) {
          localStorage.setItem(KEY, message.records[0]!.data);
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

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();

    await page.getByRole("button", { name: "Write to tag" }).click();
    await expect(page.getByText(/Written\./)).toBeVisible();

    await page.goto(`/pets/${petId}`);
    await page.getByLabel("Link a tag by its ID").fill(id);
    await page.getByRole("button", { name: "Link tag" }).click();
    await expect(page.getByText(/has not been scanned back yet/)).toBeVisible();

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    await expect(page.getByRole("heading", { name: `Tag ${id}` })).toBeVisible();
    await expect(page.getByText("Written and confirmed.")).toBeVisible();
    // An ID but no animal: said as a badge, not left to the body text.
    await expect(page.getByText("Not assigned", { exact: true })).toBeVisible();

    await page.goto(`/pets/${petId}`);
    // Typed on a phone, in whatever case: normalised to the one ID.
    await page.getByLabel("Link a tag by its ID").fill(id.toLowerCase());
    await page.getByRole("button", { name: "Link tag" }).click();
    await expect(page.getByText(`Tag ${id} linked.`)).toBeVisible();
    await expect(page.getByTestId("tag-label")).toHaveText(id);
  });

  test("an ID no tag carries is refused", async ({ page }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(page.request, label(testInfo), `NoSuch${label(testInfo)}`);

    await page.goto(`/pets/${petId}`);
    await page.getByLabel("Link a tag by its ID").fill("CDO-999999");
    await page.getByRole("button", { name: "Link tag" }).click();

    await expect(page.getByText("No tag has that ID.", { exact: false })).toBeVisible();
  });

  test("tag storage lists a new stock tag, and says what it still needs", async ({ page }) => {
    await stubBlankTag(page);
    await viewAs(page, "veterinary_staff");

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();

    await page.goto("/tags");
    const row = page.getByTestId("stock-tag").filter({ hasText: id });
    await expect(row).toBeVisible();
    // Never read back, so not linkable yet — and the row says what to do about it.
    await expect(row).toContainText("Scan once to confirm");
  });

  /**
   * A generated ID changed by hand — for a collar pre-printed with its own
   * number — and the refusal that keeps a typed ID as trustworthy as a
   * generated one: no two tags may share it.
   */
  test("a generated ID can be changed by hand, and one already taken is refused", async ({
    page,
  }) => {
    await stubBlankTag(page);
    await viewAs(page, "veterinary_staff");
    const chosen = `PRE-${Date.now().toString(36)}`.toUpperCase();

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const generated = (await idText.textContent())!.trim();

    await page.getByRole("button", { name: "Change ID" }).click();
    // Typed in lower case on a phone; stored as the one normalised ID.
    await page.getByLabel("New ID").fill(chosen.toLowerCase());
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(idText).toHaveText(chosen);

    await page.goto("/tags");
    await expect(page.getByTestId("stock-tag").filter({ hasText: chosen })).toBeVisible();
    await expect(page.getByTestId("stock-tag").filter({ hasText: generated })).toHaveCount(0);

    // A second blank tag cannot take the ID the first one now carries.
    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    await expect(page.getByTestId("stock-tag-id")).toHaveText(/^CDO-\d{6}$/);
    await page.getByRole("button", { name: "Change ID" }).click();
    await page.getByLabel("New ID").fill(chosen);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByText("Another tag already has that ID.", { exact: false }),
    ).toBeVisible();
  });

  /**
   * A tag carrying a well-formed code the register does not know — what a
   * development server reset leaves behind — is reused rather than stranded,
   * and the rewrite is confirmed the same way as any other stock tag.
   */
  test("a tag with a code the register does not know can be reused", async ({ page }) => {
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
        removeEventListener() {}
        async write(message: { records: { data: string }[] }, options?: { overwrite?: boolean }) {
          // A real tag that already carries data refuses a non-overwriting write.
          if (options?.overwrite === false && localStorage.getItem(KEY)) {
            throw new DOMException("The tag is not empty.", "NotSupportedError");
          }
          localStorage.setItem(KEY, message.records[0]!.data);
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

    await page.getByRole("button", { name: "Reuse this tag" }).click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();

    await page.getByRole("button", { name: "Write to tag" }).click();
    await expect(page.getByText(/Written\./)).toBeVisible();

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    await expect(page.getByRole("heading", { name: `Tag ${id}` })).toBeVisible();
    await expect(page.getByText("Written and confirmed.")).toBeVisible();
  });

  test("field personnel are not offered to reuse an unknown tag", async ({ page }) => {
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

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();
    await page.getByRole("button", { name: "Write to tag" }).click();
    await expect(page.getByText(/Written\./)).toBeVisible();

    await page.goto("/pets/new");
    await expect(page.locator(`#tagLabel option[value="${id}"]`)).toHaveCount(0);

    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    await expect(page.getByText("Written and confirmed.")).toBeVisible();
    // An ID but no animal: said as a badge, not left to the body text.
    await expect(page.getByText("Not assigned", { exact: true })).toBeVisible();

    const name = `Collared${label(testInfo)}`;
    await page.goto("/pets/new");
    await page.getByLabel("Owner").click();
    await page.getByRole("listbox").getByRole("option").first().click();
    await page.getByLabel("Pet name").fill(name);
    await page.getByLabel("Species").selectOption("dog");
    await page.getByLabel("Collar tag (optional)").selectOption(id);
    await page.getByRole("button", { name: "Create pet" }).click();

    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByTestId("tag-label")).toHaveText(id);

    await page.goto("/tags");
    await expect(page.getByTestId("stock-tag").filter({ hasText: id })).toHaveCount(0);
  });
});
