import { describe, expect, it } from "vitest";
import {
  PET_SEX_CHOICES,
  isPetSexChoice,
  missingPetInfo,
  petInputSchema,
  petSexChoiceSchema,
  petSexLabel,
  syncOperationSchema,
} from "@identipet/domain";

/*
  "Unknown" is no longer a sex anyone can choose. Pets saved with it before the
  rule stay as they are and read "Not recorded" until staff edit them; every
  write path refuses to create or set it.
*/

const PET = {
  ownerId: "c0000000-0000-4000-8000-000000000001",
  name: "Bantay",
  species: "dog",
  breed: "",
  color: "",
  birthDate: "",
  distinguishingMarks: "",
};

const COMPLETE = {
  breed: "Aspin",
  color: "Brown",
  birthDate: "2022-01-01",
  distinguishingMarks: "Notched ear",
  photoPath: "pets/a.jpg",
};

describe("pet sex choices", () => {
  it("offers Male and Female only", () => {
    expect(PET_SEX_CHOICES).toEqual(["male", "female"]);
    expect(petSexChoiceSchema.options).toEqual(["male", "female"]);
  });

  it.each(["male", "female"])("accepts %s on a pet", (sex) => {
    expect(petInputSchema.safeParse({ ...PET, sex }).success).toBe(true);
  });

  it.each([["unknown"], [""], [undefined]])("refuses %j with the form's message", (sex) => {
    const parsed = petInputSchema.safeParse({ ...PET, sex });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toEqual([
      expect.objectContaining({ path: ["sex"], message: "Choose Male or Female." }),
    ]);
  });

  it("tells a choosable value from a stored one", () => {
    expect(isPetSexChoice("male")).toBe(true);
    expect(isPetSexChoice("female")).toBe(true);
    expect(isPetSexChoice("unknown")).toBe(false);
    expect(isPetSexChoice(null)).toBe(false);
  });
});

describe("a stored sex, as people read it", () => {
  it("labels Male, Female and an old unknown as Not recorded", () => {
    expect(petSexLabel("male")).toBe("Male");
    expect(petSexLabel("female")).toBe("Female");
    expect(petSexLabel("unknown")).toBe("Not recorded");
  });

  it("flags an old unknown pet in Missing info, first", () => {
    expect(missingPetInfo({ ...COMPLETE, sex: "unknown" })).toEqual(["Sex not recorded"]);
    expect(missingPetInfo({ ...COMPLETE, sex: "male", breed: null })).toEqual(["No breed"]);
    expect(missingPetInfo({ ...COMPLETE, sex: "unknown", photoPath: null })).toEqual([
      "Sex not recorded",
      "No photograph",
    ]);
  });
});

describe("offline field changes", () => {
  const update = (payload: object) =>
    syncOperationSchema.safeParse({
      clientOperationId: "a0000000-0000-4000-8000-000000000001",
      entity: "pet_update",
      capturedAt: Date.now(),
      petId: "d0000000-0000-4000-8000-000000000001",
      baseVersion: 1,
      payload,
    });

  it("may leave sex out, so an old unknown pet can change other fields", () => {
    expect(update({ name: "Bantay II" }).success).toBe(true);
  });

  it("may set Male or Female", () => {
    expect(update({ sex: "female" }).success).toBe(true);
  });

  it("may not set unknown", () => {
    expect(update({ sex: "unknown" }).success).toBe(false);
  });
});
