import { describe, expect, it } from "vitest";
import { photoFormat } from "@/lib/photos/store.types";

/**
 * What counts as a photo id.
 *
 * `/api/photos/[id]` takes its id straight from the URL and that string then
 * becomes an object key in Supabase Storage. A suffix check — "ends with .png"
 * — was the first version, and it admits `../../elsewhere.png`. Nothing is
 * known to escape a bucket that way, but the set of valid ids is tiny and
 * exactly describable, so describing it is cheaper than reasoning about what
 * an object store does with `..`.
 */

describe("ids this application generates", () => {
  it.each(["jpeg", "png"] as const)("accepts a 32-hex id ending in %s", (format) => {
    expect(photoFormat(`${"a".repeat(32)}.${format}`)).toBe(format);
  });

  it("reads the format from the extension", () => {
    expect(photoFormat(`${"0".repeat(32)}.png`)).toBe("png");
    expect(photoFormat(`${"0".repeat(32)}.jpeg`)).toBe("jpeg");
  });
});

describe("ids it did not", () => {
  /*
    The reason this is a whitelist. Each of these ends in a real extension and
    each would have passed a suffix check.
  */
  it.each([
    "../../elsewhere.png",
    "../secrets.jpeg",
    "..%2f..%2fx.png",
    "folder/nested.png",
    `${"a".repeat(32)}/../other.png`,
  ])("rejects %s", (id) => {
    expect(photoFormat(id)).toBeNull();
  });

  it.each([
    "",
    "photo.png",
    `${"a".repeat(31)}.png`,
    `${"a".repeat(33)}.png`,
    `${"g".repeat(32)}.png`,
    `${"A".repeat(32)}.png`,
    `${"a".repeat(32)}.gif`,
    `${"a".repeat(32)}`,
    `${"a".repeat(32)}.png.exe`,
  ])("rejects %s", (id) => {
    expect(photoFormat(id)).toBeNull();
  });

  /*
    Anchoring, specifically. An unanchored pattern matches anywhere in the
    string and admits the exact thing it was written to exclude.
  */
  it("rejects a valid id with anything appended or prepended", () => {
    const valid = `${"a".repeat(32)}.png`;
    expect(photoFormat(`prefix/${valid}`)).toBeNull();
    expect(photoFormat(`${valid}/suffix`)).toBeNull();
    expect(photoFormat(`\n${valid}`)).toBeNull();
  });
});
