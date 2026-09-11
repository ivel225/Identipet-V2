import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTagLabel, TAG_LABEL_MAX } from "@identipet/domain";

/**
 * The collar's printed label: optional, normalised, and held to the same rule
 * the database enforces, so the form cannot accept what the insert refuses.
 */
describe("parseTagLabel", () => {
  it("treats an empty or missing field as no label", () => {
    expect(parseTagLabel(undefined)).toEqual({ ok: true, label: null });
    expect(parseTagLabel(null)).toEqual({ ok: true, label: null });
    expect(parseTagLabel("   ")).toEqual({ ok: true, label: null });
  });

  it("normalises case and surrounding space, so one label cannot be two", () => {
    expect(parseTagLabel("  cdo-0042 ")).toEqual({ ok: true, label: "CDO-0042" });
  });

  it("refuses characters the database refuses", () => {
    expect(parseTagLabel("CDO 0042").ok).toBe(false);
    expect(parseTagLabel("-0042").ok).toBe(false);
    expect(parseTagLabel("CDO/42").ok).toBe(false);
  });

  it("refuses a label longer than the column allows", () => {
    expect(parseTagLabel("A".repeat(TAG_LABEL_MAX)).ok).toBe(true);
    expect(parseTagLabel("A".repeat(TAG_LABEL_MAX + 1)).ok).toBe(false);
  });

  it("refuses something that is not text at all", () => {
    // It runs behind a Server Action, which receives whatever a caller sends.
    expect(parseTagLabel(42).ok).toBe(false);
  });
});

describe("the label rule and the database", () => {
  const migration = readFileSync(
    join(import.meta.dirname, "../../../../supabase/migrations/20260911000035_tag_labels.sql"),
    "utf8",
  );

  it("agree on the maximum length", () => {
    expect(migration).toContain(`length(label) <= ${TAG_LABEL_MAX}`);
  });

  it("agree on the characters allowed", () => {
    expect(migration).toContain("label ~ '^[A-Z0-9][A-Z0-9-]*$'");
  });

  it("keep the label off the chip and out of scan resolution", () => {
    // Stated in the column comment, where anybody inspecting the schema reads it.
    expect(migration).toMatch(/NOT written to the chip and NOT used to resolve scans/);
  });
});
