import { describe, expect, it } from "vitest";
import { looksLikeTagLabel } from "@identipet/domain";

/**
 * Typed lookup by the ID printed on a tag.
 *
 * The scan resolver sends anything shaped like a printed ID to the label
 * lookup, and everything else to the token parser. Getting the split wrong in
 * either direction breaks a real tag: a token treated as a label never
 * resolves, and a label treated as a token reports "malformed".
 */
describe("looksLikeTagLabel", () => {
  it("recognises printed tag IDs, in any case", () => {
    expect(looksLikeTagLabel("CDO-000001")).toBe(true);
    expect(looksLikeTagLabel("  cdo-000042 ")).toBe(true);
    expect(looksLikeTagLabel("CDO-7")).toBe(true);
  });

  it("does not claim a tag code or a full payload", () => {
    expect(looksLikeTagLabel("a1b2c3d4e5f60718293a4b5c6d7e8f90")).toBe(false);
    expect(looksLikeTagLabel("identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90")).toBe(false);
  });

  it("does not claim text that is neither", () => {
    expect(looksLikeTagLabel("")).toBe(false);
    expect(looksLikeTagLabel("this-is-not-a-tag")).toBe(false);
    expect(looksLikeTagLabel("CDO")).toBe(false);
  });
});
