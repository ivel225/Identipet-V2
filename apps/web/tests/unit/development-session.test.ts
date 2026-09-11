import { describe, expect, it } from "vitest";
import { developmentSessionEnabled } from "@/lib/data/source";

describe("development session gate", () => {
  it("allows fixture sessions while developing", () => {
    expect(developmentSessionEnabled("fixtures", "development")).toBe(true);
  });

  it("disables the fixture role switcher in an ordinary production build", () => {
    expect(developmentSessionEnabled("fixtures", "production")).toBe(false);
  });

  it("permits only the explicit production-build test harness", () => {
    expect(developmentSessionEnabled("fixtures", "production", true)).toBe(true);
  });

  it("never enables the switcher when real data is attached", () => {
    expect(developmentSessionEnabled("supabase", "development")).toBe(false);
    expect(developmentSessionEnabled("supabase", "production", true)).toBe(false);
  });
});
