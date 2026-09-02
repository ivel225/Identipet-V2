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
async function freshPet(request: APIRequestContext, label: string): Promise<string> {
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
            name: `Pet${label}`,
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
    otherwise would be a promise the platform cannot keep, so the interface says
    where locking actually lives instead.
  */
  test("says plainly that a browser cannot lock a tag", async ({ page }, testInfo) => {
    await stubNfc(page);
    await viewAs(page, "veterinary_staff");
    const petId = await freshPet(page.request, label(testInfo));

    await page.goto(`/pets/${petId}`);
    await page.getByRole("button", { name: "Issue a tag" }).click();
    await readIssuedPayload(page);

    await expect(page.getByText("Writing does not lock the tag")).toBeVisible();
    await expect(page.getByRole("button", { name: /lock/i })).toHaveCount(0);
  });
});
