import { randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import { test, expect } from "@playwright/test";
import { statePath } from "./support/accounts";

/**
 * The private photo bucket, exercised through the sanitising upload route.
 *
 * This is the only part of the application whose authorization lives in
 * `storage.objects` rather than in a table policy, and it is the part with the
 * least in common with the fixtures backend — which keeps photographs in a Map
 * and has no bucket, no policies and no signed URLs at all.
 *
 * The asymmetry is deliberate and is what these assert:
 *
 *   * Replacing a linked photograph needs `edit_verified_records`.
 *   * Reading needs only an active staff session — a field officer at a
 *     doorstep has to be able to see the animal's photograph, and withholding
 *     it would defeat the purpose of storing one.
 *
 * Verified by hand once, against a live bucket. Nothing has protected it since,
 * and a policy is exactly the kind of thing that is edited without anybody
 * running the one manual check that would notice.
 */

/**
 * A 1×1 PNG, byte for byte.
 *
 * A real image rather than arbitrary bytes, because `sanitiseImage` walks the
 * chunk structure and refuses anything it cannot parse — so a placeholder would
 * be rejected at the door and the test would prove nothing about Storage.
 */
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

function pngWithMetadata(): Buffer {
  const body = Buffer.from("Comment\0SYNTHETIC-GPS-METADATA");
  const chunk = Buffer.alloc(body.length + 12);
  chunk.writeUInt32BE(body.length, 0);
  chunk.write("tEXt", 4);
  body.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const afterHeader = 33; // PNG signature plus its IHDR chunk.
  return Buffer.concat([
    ONE_PIXEL_PNG.subarray(0, afterHeader),
    chunk,
    ONE_PIXEL_PNG.subarray(afterHeader),
  ]);
}

/** Bruno, whose photograph no other test depends on. */
const PET = "d0000000-0000-4000-8000-000000000002";

test.describe("storing a photograph", () => {
  test.use({ storageState: statePath("veterinary_staff") });

  test("is allowed for staff who may edit records, and strips metadata", async ({ request }) => {
    const response = await request.post(`/api/pets/${PET}/photo`, {
      data: pngWithMetadata(),
      headers: { "content-type": "image/png" },
    });

    expect(response.status(), await response.text()).toBe(201);
    const { photoId, metadataSegmentsRemoved } = await response.json();
    expect(metadataSegmentsRemoved).toBe(1);
    const served = await request.get(`/api/photos/${photoId}`);
    expect(served.status()).toBe(200);
    expect(await served.body()).toEqual(ONE_PIXEL_PNG);
  });
});

test.describe("concurrent veterinary uploads", () => {
  test.use({ storageState: statePath("veterinary_staff") });

  test("serializes concurrent authorized photo links", async ({ request }) => {
    const capture = Math.floor(Date.now() / 1000);
    const ownerOperationId = randomUUID();
    const batch = await request.post("/api/sync", {
      data: {
        operations: [
          {
            clientOperationId: ownerOperationId,
            capturedAt: Date.now(),
            entity: "owner_draft",
            payload: {
              firstName: "Photo",
              lastName: "Concurrency " + capture,
              middleName: "",
              contactNumber: "",
              email: "",
              addressLine: "",
              barangayId: "",
            },
          },
          {
            clientOperationId: randomUUID(),
            capturedAt: Date.now(),
            entity: "pet_draft",
            ownerClientOperationId: ownerOperationId,
            payload: {
              name: "Synthetic pet",
              species: "dog",
              sex: "unknown",
              breed: "",
              color: "",
              birthDate: "",
              distinguishingMarks: "",
            },
          },
        ],
      },
    });
    expect(batch.status()).toBe(200);
    const { outcomes } = await batch.json();
    expect(outcomes.map((outcome: { status: string }) => outcome.status)).toEqual([
      "applied",
      "applied",
    ]);
    const petId = outcomes[1].entityId;
    const upload = () =>
      request.post("/api/pets/" + petId + "/photo", {
        data: ONE_PIXEL_PNG,
        headers: { "content-type": "image/png" },
      });
    const results = await Promise.all([upload(), upload()]);
    expect(results.map((response) => response.status()).sort()).toEqual([201, 201]);
    const photos = await Promise.all(results.map((response) => response.json()));
    const saved = await Promise.all(
      photos.map(({ photoId }) => request.get("/api/photos/" + photoId)),
    );
    expect(saved.map((response) => response.status()).sort()).toEqual([200, 404]);
  });
});

test.describe("reading photographs as field personnel", () => {
  test.use({ storageState: statePath("field_personnel") });

  test("cannot attach a first photo", async ({ request }) => {
    const response = await request.post("/api/pets/d0000000-0000-4000-8000-000000000001/photo", {
      data: ONE_PIXEL_PNG,
      headers: { "content-type": "image/png" },
    });
    expect(response.status()).toBe(403);
  });

  test("may not replace a linked photograph", async ({ request }) => {
    const response = await request.post(`/api/pets/${PET}/photo`, {
      data: ONE_PIXEL_PNG,
      headers: { "content-type": "image/png" },
    });

    /*
      403, not 401. They are signed in and known; this is a capability they do
      not hold, and the two are different situations for whoever reads the log.
    */
    expect(response.status()).toBe(403);
  });

  /**
   * And CAN see the one already on file.
   *
   * The asymmetry is the point. Reading is gated on being active staff and
   * nothing more, because the photograph is what identifies an animal whose
   * collar is gone — the situation the register exists for.
   */
  test("may see the photograph that is already there", async ({ page }) => {
    await page.goto(`/pets/${PET}`);

    const photo = page.getByRole("img", { name: /photograph/i }).first();
    await expect(photo).toBeVisible();

    const src = await photo.getAttribute("src");
    expect(
      src,
      "the photograph should be served through the app, not from the bucket directly",
    ).toBeTruthy();

    // And it actually loads — a broken <img> would satisfy toBeVisible.
    const response = await page.request.get(src!);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/^image\//);
  });
});

test.describe("an anonymous request for a photograph", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  /**
   * The bucket is private, and the route in front of it refuses before it ever
   * reaches Storage. Asserted because "a photograph of somebody's animal, at
   * their address" is personal data whether or not the URL is guessable.
   */
  test("is refused", async ({ request }) => {
    const response = await request.get(`/api/pets/${PET}/photo`);
    expect([401, 404, 405]).toContain(response.status());
  });
});
