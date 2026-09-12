import { describe, expect, it } from "vitest";
import { greetingName } from "@/lib/session/greeting-name";

describe("the name somebody is greeted by", () => {
  it("is the first name", () => {
    expect(greetingName("Ana Reyes")).toBe("Ana");
  });

  it("steps over a leading title, with or without its full stop", () => {
    expect(greetingName("Dr. Lito Santos")).toBe("Lito");
    expect(greetingName("Atty Maria Cruz")).toBe("Maria");
    expect(greetingName("  Engr.   Jonas Uy ")).toBe("Jonas");
  });

  it("still says something when there is only a title", () => {
    expect(greetingName("Dr.")).toBe("Dr.");
  });
});
