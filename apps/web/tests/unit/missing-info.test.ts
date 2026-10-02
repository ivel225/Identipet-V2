import { describe, expect, it } from "vitest";
import { missingOwnerInfo, missingPetInfo } from "@identipet/domain";

/**
 * The gaps a record shows. The website and the phone both read these lists, so
 * the order and the words are part of the contract, not decoration.
 */

const OWNER = {
  contactNumber: "+63 917 555 0101",
  email: "maria@example.test",
  addressLine: "12 Max Suniel Street",
  barangayId: "b1",
  hasHouseholdLocation: true,
};

const PET = {
  breed: "Aspin",
  color: "Brown",
  birthDate: "2021-05-14",
  distinguishingMarks: "Notched left ear",
  photoPath: "pets/p1.jpg",
};

describe("missingOwnerInfo", () => {
  it("is empty for a complete household", () => {
    expect(missingOwnerInfo(OWNER)).toEqual([]);
  });

  it("names every gap, in a fixed order", () => {
    expect(
      missingOwnerInfo({
        contactNumber: null,
        email: null,
        addressLine: null,
        barangayId: null,
        hasHouseholdLocation: false,
      }),
    ).toEqual([
      "No contact number",
      "No email",
      "No street address",
      "No barangay",
      "No household location",
    ]);
  });

  // A field of spaces is as empty as no field: a form can save one.
  it("treats whitespace as missing", () => {
    expect(missingOwnerInfo({ ...OWNER, contactNumber: "   ", email: "" })).toEqual([
      "No contact number",
      "No email",
    ]);
  });
});

describe("missingPetInfo", () => {
  it("is empty for a complete animal", () => {
    expect(missingPetInfo(PET)).toEqual([]);
  });

  it("names every gap, in a fixed order", () => {
    expect(
      missingPetInfo({
        breed: null,
        color: null,
        birthDate: null,
        distinguishingMarks: null,
        photoPath: null,
      }),
    ).toEqual([
      "No breed",
      "No colour",
      "No birth date",
      "No distinguishing marks",
      "No photograph",
    ]);
  });
});
