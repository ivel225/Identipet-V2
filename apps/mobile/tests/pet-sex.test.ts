import { describe, expect, it } from "vitest";
import { PET_SEX_OPTIONS, displaySex } from "../src/pet-sex";

describe("pet sex on the phone", () => {
  it("offers only Male and Female, with nothing preselected", () => {
    expect(PET_SEX_OPTIONS).toEqual([
      { id: "male", label: "Male" },
      { id: "female", label: "Female" },
    ]);
  });

  it("reads Male and Female as they are", () => {
    expect(displaySex("male")).toBe("Male");
    expect(displaySex("female")).toBe("Female");
  });

  it("reads a stored unknown, a blank, or a missing sex as Not recorded", () => {
    expect(displaySex("unknown")).toBe("Not recorded");
    expect(displaySex("")).toBe("Not recorded");
    expect(displaySex(null)).toBe("Not recorded");
    expect(displaySex(undefined)).toBe("Not recorded");
  });
});
