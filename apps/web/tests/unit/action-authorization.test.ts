import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Capability checks, at the endpoint rather than at the button.
 *
 * The brief this project was built to says it in one line: **"Represent
 * exceptional permissions as explicit capabilities. Do not authorize only by
 * hiding UI controls."**
 *
 * The end-to-end suite was doing exactly the thing that forbids, and not in
 * one place. Inverting the capability check inside `updateOwner`, `updatePet`,
 * the vaccination guard and the tag guard — making each action admit precisely
 * the people it exists to refuse — left EVERY one of those mutants alive
 * through the entire suite.
 *
 * The reason is the same each time. The tests that cover these rules describe
 * the screen: no Edit link, no Record-a-vaccination form, no Issue-a-tag
 * button. None of them submits anything, so none of them describes a caller
 * who did not get the screen.
 *
 * A Server Action is a public POST endpoint. Every export of a `"use server"`
 * module is callable from a browser with arguments of the browser's choosing,
 * so an absent Edit link stops nobody who does not need the link. This drives
 * the actions directly, which is the only way to describe a caller the UI would
 * never have produced.
 *
 * ## Why the viewer is mocked and nothing else is
 *
 * The action is the thing under test; the session is the input being varied.
 * Everything below it — the fixtures repository, the audit trail, the write
 * path — runs for real, so a refusal here is a refusal by the code that
 * actually ships rather than by a stub standing in for it.
 */

const viewer = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/lib/session/viewer", () => ({
  getExplicitViewer: async () => viewer.current,
  getViewer: async () => viewer.current,
}));

const { createOwner, updateOwner } = await import("@/app/actions/owners");
const { createPet, updatePet } = await import("@/app/actions/pets");
const { canViewExactLocation, getHouseholdLocation } = await import("@/lib/location/access");
const { appendFixtureScan } = await import("@/lib/scan/fixture-events");
const { captureHouseholdLocation } = await import("@/app/actions/location");
const { createVaccination } = await import("@/app/actions/vaccinations");
const { issueTag, replaceTag, deactivateTag, verifyTag } = await import("@/app/actions/tags");
const { BARANGAYS, OWNERS, PETS } = await import("@/lib/data/fixtures");
const { resetStore, store } = await import("@/lib/data/store");

function asRole(role: "administrator" | "veterinary_staff" | "field_personnel") {
  viewer.current = {
    role,
    active: true,
    isDevSession: true,
    profile: { id: `p-${role}`, displayName: role, role, active: true, createdAt: "2026-01-01" },
  };
}

function ownerForm(owner: { firstName: string; lastName: string }) {
  const form = new FormData();
  form.set("firstName", owner.firstName);
  form.set("middleName", "");
  form.set("lastName", owner.lastName);
  form.set("contactNumber", "");
  form.set("email", "");
  form.set("addressLine", "Amended by a caller with no link");
  form.set("barangayId", BARANGAYS[0]!.id);
  return form;
}

function petForm(name: string, ownerId: string) {
  const form = new FormData();
  form.set("ownerId", ownerId);
  form.set("name", name);
  form.set("species", "dog");
  form.set("breed", "");
  form.set("sex", "unknown");
  form.set("color", "Amended by a caller with no link");
  form.set("birthDate", "");
  form.set("distinguishingMarks", "");
  return form;
}

const IDLE = { status: "idle" as const };

beforeEach(() => {
  resetStore();
});

describe("registration and location permissions", () => {
  it("refuses direct owner and pet registration without writing records", async () => {
    asRole("field_personnel");
    const ownerCount = store().owners.length;
    const petCount = store().pets.length;
    const refusal = {
      status: "error",
      message: "You do not have permission to register owners or pets.",
    };

    expect(await createOwner(IDLE, ownerForm({ firstName: "New", lastName: "Owner" }))).toEqual(
      refusal,
    );
    expect(await createPet(IDLE, petForm("New Pet", OWNERS[0]!.id))).toEqual(refusal);
    expect(store().owners).toHaveLength(ownerCount);
    expect(store().pets).toHaveLength(petCount);
  });

  it("authorized registration creates a verified owner", async () => {
    asRole("veterinary_staff");
    const form = ownerForm({ firstName: "New", lastName: "RegistrarTest" });
    await expect(createOwner(IDLE, form)).rejects.toThrow("REDIRECT:/owners/");
    expect(
      store().owners.find(({ lastName }) => lastName === "RegistrarTest")?.registrationStatus,
    ).toBe("verified");
  });

  it("withholds exact coordinates from somebody with no scan fallback", async () => {
    const [ownerId, point] = store().householdLocations.entries().next().value!;
    const viewer = {
      id: "p-field-unentitled",
      role: "field_personnel" as const,
      active: true,
      grants: { view_exact_location: false },
    };
    expect(await getHouseholdLocation(ownerId, { ...viewer, grants: {} })).toEqual(point);
    expect(await getHouseholdLocation(ownerId, viewer)).toBeNull();
  });

  it("limits scan-based reading to the scanned household when exact-location permission is withheld", async () => {
    const pet = PETS[0]!;
    const other = OWNERS.find(({ id }) => id !== pet.ownerId)!;
    const viewer = {
      id: "p-field-scan",
      role: "field_personnel" as const,
      active: true,
      grants: { view_exact_location: false },
    };
    expect(await canViewExactLocation(pet.ownerId, viewer)).toBe(false);
    appendFixtureScan({ actorId: viewer.id, petId: pet.id, source: "online", result: "known" });
    expect(await canViewExactLocation(pet.ownerId, viewer)).toBe(true);
    expect(await canViewExactLocation(other.id, viewer)).toBe(false);
  });

  it("refuses to write a location despite the default read permission", async () => {
    asRole("field_personnel");
    const ownerId = OWNERS[0]!.id;
    const original = store().householdLocations.get(ownerId);
    const form = new FormData();
    form.set("longitude", "124.65");
    form.set("latitude", "8.42");
    form.set("source", "manual_pin");
    form.set("consentGiven", "on");

    expect(await captureHouseholdLocation(ownerId, IDLE, form)).toEqual({
      status: "error",
      message: "You do not have permission to change household locations.",
    });
    expect(store().householdLocations.get(ownerId)).toEqual(original);
  });
});

describe("amending a VERIFIED owner", () => {
  const verified = () => OWNERS.find((o) => o.registrationStatus === "verified")!;

  it("is refused for somebody without the capability", async () => {
    asRole("field_personnel");
    const owner = verified();

    const result = await updateOwner(owner.id, owner.version, IDLE, ownerForm(owner));

    expect(result.status).toBe("error");
    expect(result.message).toMatch(/verified/i);
    expect(result.message).toMatch(/permission/i);
  });

  it("does not write, not merely report an error", async () => {
    /*
      The assertion that separates a refusal from a warning. A message saying
      "you do not have permission" over a record that was changed anyway is the
      worst of both — it looks enforced and is not.
    */
    asRole("field_personnel");
    const owner = verified();

    await updateOwner(owner.id, owner.version, IDLE, ownerForm(owner));

    const { getOwner } = await import("@/lib/data/repository");
    const after = await getOwner(owner.id);
    expect(after?.addressLine).not.toBe("Amended by a caller with no link");
  });

  it("is allowed for somebody who holds it", async () => {
    /*
      The other half. A rule that refused everybody would pass every test above
      and make the register unmaintainable.

      A successful amendment does not RETURN — it redirects to the record, so
      the success signal here is the redirect and its destination. Asserting on
      a returned status would quietly pass for an action that threw for some
      entirely different reason.
    */
    asRole("administrator");
    const owner = verified();

    await expect(updateOwner(owner.id, owner.version, IDLE, ownerForm(owner))).rejects.toThrow(
      `REDIRECT:/owners/${owner.id}`,
    );
  });
});

describe("amending a VERIFIED pet", () => {
  const verified = () => PETS.find((p) => p.registrationStatus === "verified")!;

  it("is refused for somebody without the capability", async () => {
    asRole("field_personnel");
    const pet = verified();

    const result = await updatePet(pet.id, pet.version, IDLE, petForm(pet.name, pet.ownerId));

    expect(result.status).toBe("error");
    expect(result.message).toMatch(/verified/i);
  });

  it("does not write", async () => {
    asRole("field_personnel");
    const pet = verified();

    await updatePet(pet.id, pet.version, IDLE, petForm(pet.name, pet.ownerId));

    const { getPet } = await import("@/lib/data/repository");
    const after = await getPet(pet.id);
    expect(after?.color).not.toBe("Amended by a caller with no link");
  });

  it("is allowed for somebody who holds it", async () => {
    asRole("veterinary_staff");
    const pet = verified();

    await expect(
      updatePet(pet.id, pet.version, IDLE, petForm(pet.name, pet.ownerId)),
    ).rejects.toThrow(`REDIRECT:/pets/${pet.id}`);
  });
});

describe("a caller with no session at all", () => {
  it("is refused by both actions", async () => {
    /*
      `getExplicitViewer` returns null when no role cookie is present, and this
      is what that null has to mean at a mutating endpoint. `getViewer` falls
      back to administrator, which is why the two exist separately — a fallback
      that is a convenience on a page is a catastrophe on a POST.
    */
    viewer.current = null;
    const owner = OWNERS[0]!;
    const pet = PETS[0]!;

    expect((await updateOwner(owner.id, owner.version, IDLE, ownerForm(owner))).status).toBe(
      "error",
    );
    expect(
      (await updatePet(pet.id, pet.version, IDLE, petForm(pet.name, pet.ownerId))).status,
    ).toBe("error");
  });
});

describe("recording a vaccination", () => {
  function vaccinationForm(petId: string) {
    const form = new FormData();
    form.set("petId", petId);
    form.set("vaccineName", "Rabies");
    form.set("dateAdministered", "2026-09-01");
    form.set("nextDueDate", "");
    form.set("dose", "");
    form.set("manufacturer", "");
    form.set("batchLot", "");
    form.set("administeredBy", "Somebody with no permission");
    form.set("facility", "");
    form.set("notes", "");
    return form;
  }

  it("is refused without manage_vaccinations", async () => {
    /*
      A vaccination record is a clinical statement — it is what a certificate
      is written from and what a rabies round is reconciled against. The screen
      hides the form; hiding a form is not authorization.
    */
    asRole("field_personnel");

    const result = await createVaccination(IDLE, vaccinationForm(PETS[0]!.id));

    expect(result.status).toBe("error");
    expect(result.message).toMatch(/permission/i);
  });

  it("does not write", async () => {
    asRole("field_personnel");
    const petId = PETS[0]!.id;

    const { listVaccinationsForPet } = await import("@/lib/data/repository");
    const before = (await listVaccinationsForPet(petId)).length;
    await createVaccination(IDLE, vaccinationForm(petId));

    expect((await listVaccinationsForPet(petId)).length).toBe(before);
  });

  it("is allowed for somebody who holds it", async () => {
    asRole("veterinary_staff");
    const petId = PETS[0]!.id;

    const { listVaccinationsForPet } = await import("@/lib/data/repository");
    const before = (await listVaccinationsForPet(petId)).length;
    const result = await createVaccination(IDLE, vaccinationForm(petId));

    expect(result.status).not.toBe("error");
    expect((await listVaccinationsForPet(petId)).length).toBe(before + 1);
  });
});

describe("the four tag actions", () => {
  /*
    All four share one guard, so all four are checked — a guard shared by four
    endpoints is four endpoints' worth of exposure, and it is the sharing that
    makes it easy to assume one test covers it.

    A collar tag is the identity a stray animal is resolved by. Issuing one to
    the wrong pet, or deactivating one, is not recoverable by looking at the
    animal.
  */
  it("are all refused without manage_tags", async () => {
    asRole("field_personnel");
    const petId = PETS[0]!.id;

    const outcomes = [
      await issueTag(petId),
      await verifyTag("t-does-not-matter", "a".repeat(32)),
      await replaceTag("t-does-not-matter", "a reason long enough to pass validation"),
      await deactivateTag("t-does-not-matter", "a reason long enough to pass validation"),
    ];

    for (const outcome of outcomes) {
      expect(outcome.status).toBe("error");
      expect(outcome.message).toMatch(/permission/i);
    }
  });

  it("refuse before touching the record, not after", async () => {
    // The tag ids above are deliberately nonsense. A guard that ran after the
    // lookup would answer "that tag could not be found", which leaks that the
    // caller got far enough to be told — and would pass a test that only
    // checked for SOME error.
    asRole("field_personnel");

    const outcome = await replaceTag("t-does-not-matter", "a reason long enough to pass");
    expect(outcome.message).toMatch(/permission/i);
    expect(outcome.message).not.toMatch(/could not be found/i);
  });

  it("do not refuse somebody who holds it", async () => {
    /*
      Asserted as "not a PERMISSION refusal" rather than as success. Issuing
      may still be refused for a business reason — this pet already has a live
      tag, and one live tag per pet is a rule of its own — and conflating the
      two would make this test fail for a reason that has nothing to do with
      what it is checking.
    */
    asRole("veterinary_staff");

    const outcome = await issueTag(PETS[0]!.id);
    expect(outcome.message ?? "").not.toMatch(/permission/i);
  });
});
