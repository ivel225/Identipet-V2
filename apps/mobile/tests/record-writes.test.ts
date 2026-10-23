import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * How the device classifies the answer to a write.
 *
 * The record screens can now edit, archive, correct and maintain tags, and
 * each of those can come back four different ways. The distinction is not
 * cosmetic — it decides what the person holding the phone is told to do:
 *
 *   * `invalid` puts the server's complaints BESIDE the fields they are about,
 *     so a bad birth date is visible where it was typed;
 *   * `conflict` means somebody else amended the record first, and the only
 *     correct instruction is to look at it again rather than to try harder;
 *   * `refused` is the server's sentence, shown as it was written;
 *   * `offline` is nobody's mistake and must not read as one.
 *
 * Collapsing any two of them produces the failure this project keeps finding
 * on the scan screen: a message that sends somebody to fix the wrong thing. So
 * the mapping is tested here, against a mocked `fetch`, because what is under
 * test is this app's reading of a status code rather than the server's choice
 * of one — the routes themselves are covered by the web app's own suites.
 */

const { updatePetRecord, setPetArchived, actOnTag } = await import("../src/api");

const IDENTITY = { baseUrl: "http://localhost:3000", role: "veterinary_staff" as const };

const PET_EDIT = {
  ownerId: "00000000-0000-4000-8000-000000000000",
  name: "Bantay",
  species: "dog",
  breed: "",
  sex: "unknown",
  color: "",
  birthDate: "",
  distinguishingMarks: "",
};

function respondWith(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: status >= 200 && status < 300,
        status,
        json: () => Promise.resolve(body),
      }),
    ),
  );
}

function failWith(error: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(error)),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("amending a record", () => {
  it("passes the server's own confirmation through", async () => {
    respondWith(200, { message: "Changes saved." });

    const result = await updatePetRecord("pet-1", PET_EDIT, 3, IDENTITY);

    expect(result).toEqual({ kind: "saved", message: "Changes saved." });
  });

  it("keeps field complaints attached to their fields", async () => {
    respondWith(400, {
      message: "Check the highlighted fields.",
      fieldErrors: { birthDate: ["Use YYYY-MM-DD."] },
    });

    const result = await updatePetRecord("pet-1", PET_EDIT, 3, IDENTITY);

    expect(result.kind).toBe("invalid");
    if (result.kind !== "invalid") return;
    expect(result.fieldErrors.birthDate).toEqual(["Use YYYY-MM-DD."]);
  });

  /*
    The outcome the optimistic version exists to produce. It must not arrive as
    a validation error, because there is nothing on the form to correct.
  */
  it("reports a stale version as a conflict, not as a bad field", async () => {
    respondWith(409, {
      message: "Someone else changed this record while you were editing.",
      currentVersion: 4,
    });

    const result = await updatePetRecord("pet-1", PET_EDIT, 3, IDENTITY);

    expect(result.kind).toBe("conflict");
    expect(result.message).toMatch(/someone else/i);
  });

  it("still says what a conflict means when the server sends no words", async () => {
    respondWith(409, {});

    const result = await updatePetRecord("pet-1", PET_EDIT, 3, IDENTITY);

    expect(result).toEqual({
      kind: "conflict",
      message: "Someone else changed this record while you were editing.",
    });
  });

  it("shows a refusal in the server's words", async () => {
    respondWith(403, { message: "You do not have permission to archive records." });

    const result = await setPetArchived("pet-1", true, "", IDENTITY);

    expect(result).toEqual({
      kind: "refused",
      message: "You do not have permission to archive records.",
    });
  });

  /*
    No signal is not a refusal. A phone in a barangay with no coverage must be
    told to try later, not that the office said no.
  */
  it("reports an unreachable server as offline", async () => {
    failWith(new TypeError("Network request failed"));

    const result = await setPetArchived("pet-1", true, "Duplicate of an older record.", IDENTITY);

    expect(result.kind).toBe("offline");
    expect(result.message).toMatch(/signal/i);
  });
});

describe("acting on a tag", () => {
  /*
    Replacing hands back a payload; deactivating does not. The screen decides
    whether to ask for a write from exactly this, so a payload invented where
    there was none would send somebody to write a code that does not exist —
    and a payload dropped where there was one would strand a retired collar
    with its replacement unwritten.
  */
  it("carries a replacement payload when the server issued one", async () => {
    respondWith(201, {
      message: "Replacement issued.",
      tagId: "tag-2",
      label: "CDO-000009",
      payload: "identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90",
    });

    const result = await actOnTag("tag-1", "replace", { reason: "The collar broke." }, IDENTITY);

    expect(result.kind).toBe("done");
    if (result.kind !== "done") return;
    expect(result.issued).toEqual({
      tagId: "tag-2",
      label: "CDO-000009",
      payload: "identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90",
    });
  });

  it("carries none when there was nothing to write", async () => {
    respondWith(200, { message: "Tag deactivated." });

    const result = await actOnTag("tag-1", "deactivate", { reason: "Lost at the gate." }, IDENTITY);

    expect(result).toEqual({ kind: "done", message: "Tag deactivated.", issued: undefined });
  });

  it("reports a refusal rather than pretending it was done", async () => {
    respondWith(422, { message: "That tag is already inactive." });

    const result = await actOnTag("tag-1", "deactivate", { reason: "Lost at the gate." }, IDENTITY);

    expect(result).toEqual({
      kind: "refused",
      message: "That tag is already inactive.",
      status: 422,
    });
  });
});
