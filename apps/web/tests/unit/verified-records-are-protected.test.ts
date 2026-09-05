import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The verified-record rule, checked at the endpoint rather than at the button.
 *
 * The brief this project was built to says it in one line: **"Represent
 * exceptional permissions as explicit capabilities. Do not authorize only by
 * hiding UI controls."**
 *
 * The end-to-end suite was doing exactly the thing that forbids. Three tests
 * cover verified records — field personnel are offered no Edit link, field
 * personnel cannot open the edit form, veterinary staff can — and all three
 * describe the UI. None of them submits anything. So when the mutation harness
 * inverted the capability check inside `updateOwner` and `updatePet`, making
 * the action admit precisely the people it exists to refuse, both mutants
 * SURVIVED the entire suite.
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

const { updateOwner } = await import("@/app/actions/owners");
const { updatePet } = await import("@/app/actions/pets");
const { BARANGAYS, OWNERS, PETS } = await import("@/lib/data/fixtures");
const { resetStore } = await import("@/lib/data/store");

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
