import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Pet photographs.
 *
 * The reason these are private and the reason the bytes are rewritten before
 * storage are the same reason: a photo taken at the household carries the
 * household's GPS in its EXIF. This project revokes exact location at the
 * column level, gates it behind a capability or an earned scan, and keeps it
 * out of the audit trail. A picture with the coordinates still inside it,
 * viewable by any active staff member, would undo all of that at once.
 *
 * So the assertions that matter here are about ABSENCE — in the stored bytes,
 * over the real HTTP path, not in a unit test of the parser.
 */

const ADMIN = { "x-identipet-dev-role": "administrator" };
const VET = { "x-identipet-dev-role": "veterinary_staff" };
const FIELD = { "x-identipet-dev-role": "field_personnel" };

const SECRET = "GPS-8.4761-124.6412";

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

function seg(marker: number, body: number[]): number[] {
  const length = body.length + 2;
  return [0xff, marker, (length >> 8) & 0xff, length & 0xff, ...body];
}

/** A JPEG carrying a recognisable GPS string in its EXIF segment. */
function jpegWithExif(): Buffer {
  return Buffer.from([
    0xff,
    0xd8,
    ...seg(0xe1, [...ascii("Exif\0\0"), ...ascii(SECRET)]),
    ...seg(0xdb, [0x00, 0x01, 0x02]),
    ...seg(0xc0, [0x08, 0x00, 0x10, 0x00, 0x10, 0x01]),
    0xff,
    0xda,
    0x00,
    0x08,
    0x01,
    0x01,
    0x00,
    0x00,
    0x3f,
    0x00,
    0xaa,
    0xbb,
    0xcc,
    0xff,
    0xd9,
  ]);
}

async function makePet(request: APIRequestContext, label: string): Promise<string> {
  const ownerRef = crypto.randomUUID();
  const res = await request.post("/api/sync", {
    headers: ADMIN,
    data: {
      operations: [
        {
          clientOperationId: ownerRef,
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName: "Photo",
            middleName: "",
            lastName: label,
            contactNumber: "",
            email: "",
            addressLine: "",
            barangayId: "",
          },
        },
        {
          clientOperationId: crypto.randomUUID(),
          entity: "pet_draft",
          capturedAt: 1_756_000_000_001,
          ownerClientOperationId: ownerRef,
          payload: {
            name: `${label}Dog`,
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
  return (await res.json()).outcomes[1].entityId;
}

function label(testInfo: { testId: string }) {
  return `Ph${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-5)}${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

async function upload(request: APIRequestContext, petId: string, body: Buffer, headers = ADMIN) {
  return request.post(`/api/pets/${petId}/photo`, {
    headers: { ...headers, "content-type": "image/jpeg" },
    data: body,
  });
}

test.describe("the coordinates do not survive the upload", () => {
  test("EXIF is gone from the bytes actually served back", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));

    const posted = await upload(request, petId, jpegWithExif());
    expect(posted.status()).toBe(201);

    const { photoId, metadataSegmentsRemoved } = await posted.json();
    expect(metadataSegmentsRemoved).toBeGreaterThan(0);

    const fetched = await request.get(`/api/photos/${photoId}`, { headers: ADMIN });
    expect(fetched.status()).toBe(200);
    expect(fetched.headers()["content-type"]).toBe("image/jpeg");

    // The whole point of this file. Any staff member may view a photo, which is
    // a weaker bar than exact location — safe only because the coordinates are
    // not in there any more.
    const served = (await fetched.body()).toString("latin1");
    expect(served).not.toContain(SECRET);
    expect(served).not.toContain("Exif");

    // And it is still a decodable JPEG, not just a shorter file.
    expect(served.slice(0, 2)).toBe("\xff\xd8");
    expect(served.slice(-2)).toBe("\xff\xd9");
  });

  test("a field person who can view the photo still cannot read a location from it", async ({
    request,
  }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    const { photoId } = await (await upload(request, petId, jpegWithExif())).json();

    const fetched = await request.get(`/api/photos/${photoId}`, { headers: FIELD });
    expect(fetched.status()).toBe(200);
    expect((await fetched.body()).toString("latin1")).not.toContain(SECRET);
  });
});

test.describe("who may change a photograph", () => {
  test("an anonymous caller is refused", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));

    // No role header at all. getViewer() would default this to administrator,
    // which is why the route uses getExplicitViewer().
    const response = await request.post(`/api/pets/${petId}/photo`, {
      headers: { "content-type": "image/jpeg" },
      data: jpegWithExif(),
    });
    expect(response.status()).toBe(401);
  });

  /*
    The first photograph is anybody's to add: it is how a field capture gets
    its picture, through the phone's queue to this same route. Replacing one is
    what needs edit_verified_records — that changes how the animal is known.
  */
  test("field personnel may add the first photograph", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    expect((await upload(request, petId, jpegWithExif(), FIELD)).status()).toBe(201);
  });

  test("field personnel may not replace one", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    expect((await upload(request, petId, jpegWithExif(), VET)).status()).toBe(201);

    const response = await upload(request, petId, jpegWithExif(), FIELD);
    expect(response.status()).toBe(403);
    expect((await response.json()).message).toContain("permission");
  });

  test("veterinary staff may, holding edit_verified_records", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    expect((await upload(request, petId, jpegWithExif(), VET)).status()).toBe(201);
  });
});

test.describe("who may view one", () => {
  test("an anonymous caller is refused", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    const { photoId } = await (await upload(request, petId, jpegWithExif())).json();

    const response = await request.get(`/api/photos/${photoId}`);
    expect(response.status()).toBe(401);
  });

  test("an unknown id is a 404 that reveals nothing", async ({ request }) => {
    const response = await request.get(`/api/photos/${"0".repeat(32)}`, { headers: ADMIN });
    expect(response.status()).toBe(404);
    // No hint about whether the id was well-formed, or how many exist.
    expect(await response.text()).not.toContain("pet");
  });

  /*
    An id from the URL becomes an object key in Supabase Storage, so the store
    matches it against the exact shape this application generates rather than
    checking that it ends in `.png`. A suffix check admits every path below.

    Exercised through the FIXTURE backend, which is the only one any suite
    reaches — which is why the same guard lives in both, rather than only in
    the object-storage one where nothing could test it.
  */
  // A loop, not `test.each` — that is vitest's, and Playwright's `test` has no
  // such property.
  for (const id of [
    "../../elsewhere.png",
    "../secrets.jpeg",
    "folder/nested.png",
    "photo.png",
    `${"a".repeat(32)}.gif`,
    `${"a".repeat(32)}.png.exe`,
  ]) {
    test(`a malformed id (${id}) is a 404, not a storage lookup`, async ({ request }) => {
      const response = await request.get(`/api/photos/${encodeURIComponent(id)}`, {
        headers: ADMIN,
      });

      expect(response.status()).toBe(404);
    });
  }

  test("a photo is never cached", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    const { photoId } = await (await upload(request, petId, jpegWithExif())).json();

    const response = await request.get(`/api/photos/${photoId}`, { headers: ADMIN });
    // A photograph of someone's animal must not sit in a shared cache.
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["cache-control"]).toContain("private");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  });
});

test.describe("what is accepted", () => {
  test("a renamed non-image is refused, whatever it claims to be", async ({
    request,
  }, testInfo) => {
    const petId = await makePet(request, label(testInfo));

    // Content-Type says image/jpeg. The bytes say otherwise, and the bytes win.
    const response = await upload(request, petId, Buffer.from("<?php system($_GET[0]); ?>"));

    expect(response.status()).toBe(400);
    expect((await response.json()).message).toContain("JPEG and PNG");
  });

  test("an empty upload is refused", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    expect((await upload(request, petId, Buffer.alloc(0))).status()).toBe(400);
  });

  test("a truncated image is refused rather than half-stored", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    const full = jpegWithExif();
    expect((await upload(request, petId, full.subarray(0, 12))).status()).toBe(400);
  });
});

test.describe("replacing and removing", () => {
  test("replacing forgets the old bytes", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    const first = await (await upload(request, petId, jpegWithExif())).json();
    const second = await (await upload(request, petId, jpegWithExif())).json();

    expect(second.photoId).not.toBe(first.photoId);
    // The superseded photograph is genuinely gone, not merely unreferenced.
    // This is the one hard delete in the project.
    expect((await request.get(`/api/photos/${first.photoId}`, { headers: ADMIN })).status()).toBe(
      404,
    );
  });

  test("removing leaves the audit entry but not the photo", async ({ page, request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    const { photoId } = await (await upload(request, petId, jpegWithExif())).json();

    expect((await request.delete(`/api/pets/${petId}/photo`, { headers: ADMIN })).status()).toBe(
      204,
    );
    expect((await request.get(`/api/photos/${photoId}`, { headers: ADMIN })).status()).toBe(404);

    await page
      .context()
      .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
    await page.goto("/audit");
    await expect(
      page.getByTestId("audit-entry").filter({ hasText: "photograph removed" }).first(),
    ).toBeVisible();
  });

  test("field personnel cannot remove one", async ({ request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    await upload(request, petId, jpegWithExif());

    expect((await request.delete(`/api/pets/${petId}/photo`, { headers: FIELD })).status()).toBe(
      403,
    );
  });
});

test.describe("on the pet record", () => {
  async function viewAs(
    page: Page,
    role: "administrator" | "veterinary_staff" | "field_personnel",
  ) {
    await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
  }

  test("uploading through the browser says what was stripped", async ({
    page,
    request,
  }, testInfo) => {
    const petId = await makePet(request, label(testInfo));

    await viewAs(page, "administrator");
    await page.goto(`/pets/${petId}`);

    await expect(page.getByTestId("pet-photo")).toContainText("No photograph on file");

    await page.getByTestId("pet-photo").locator('input[type="file"]').setInputFiles({
      name: "muning.jpg",
      mimeType: "image/jpeg",
      buffer: jpegWithExif(),
    });

    // Scoped to the card. A bare getByRole("alert") also matches Next's route
    // announcer, which is an empty live region present on every page.
    //
    // Not just "saved" — the person took this picture at the household and is
    // told, in the interface, that the location their camera recorded is gone.
    const message = page.getByTestId("pet-photo").getByRole("alert");
    await expect(message).toContainText("metadata section");
    await expect(message).toContainText("location");

    const image = page.getByRole("img", { name: /photographed for identification/ });
    await expect(image).toBeVisible();
    // Served through the checked route, never a public path.
    expect(await image.getAttribute("src")).toMatch(/^\/api\/photos\//);
  });

  test("a rejected file explains why, in the interface", async ({ page, request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));

    await viewAs(page, "administrator");
    await page.goto(`/pets/${petId}`);

    await page
      .getByTestId("pet-photo")
      .locator('input[type="file"]')
      .setInputFiles({
        name: "notes.jpg",
        mimeType: "image/jpeg",
        buffer: Buffer.from("this is not an image"),
      });

    await expect(page.getByTestId("pet-photo").getByRole("alert")).toContainText("JPEG and PNG");
    await expect(page.getByRole("img", { name: /photographed/ })).toHaveCount(0);
  });

  test("field personnel see the photograph but no controls", async ({
    page,
    request,
  }, testInfo) => {
    const petId = await makePet(request, label(testInfo));
    await upload(request, petId, jpegWithExif());

    await viewAs(page, "field_personnel");
    await page.goto(`/pets/${petId}`);

    // Seeing the animal is the whole point for someone in the field.
    await expect(page.getByRole("img", { name: /photographed for identification/ })).toBeVisible();
    // Hiding the control is courtesy; the 403 asserted above is the real guard.
    await expect(page.getByTestId("pet-photo")).not.toContainText("Replace photograph");
    await expect(page.getByTestId("pet-photo")).not.toContainText("Add a photograph");
  });

  test("field personnel are offered the first photograph", async ({ page, request }, testInfo) => {
    const petId = await makePet(request, label(testInfo));

    await viewAs(page, "field_personnel");
    await page.goto(`/pets/${petId}`);

    await expect(page.getByTestId("pet-photo")).toContainText("Add a photograph");
    await expect(page.getByTestId("pet-photo").getByRole("button", { name: "Remove" })).toHaveCount(
      0,
    );
  });
});
