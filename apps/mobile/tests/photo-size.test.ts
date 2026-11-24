import { describe, expect, it } from "vitest";
import { MAX_PHOTO_EDGE, resizeTarget } from "../src/photo-size";

describe("resizing a photograph before it is stored", () => {
  it("scales a landscape phone photo to 1280 px wide", () => {
    expect(resizeTarget(4000, 3000)).toEqual({ width: MAX_PHOTO_EDGE });
  });

  it("scales a portrait photo to 1280 px tall", () => {
    expect(resizeTarget(3000, 4000)).toEqual({ height: MAX_PHOTO_EDGE });
  });

  it("never enlarges a photo that is already small", () => {
    expect(resizeTarget(800, 600)).toBeNull();
    expect(resizeTarget(1280, 960)).toBeNull();
  });

  it("caps a photo whose size the picker did not report", () => {
    expect(resizeTarget(undefined, undefined)).toEqual({ width: MAX_PHOTO_EDGE });
    expect(resizeTarget(0, 0)).toEqual({ width: MAX_PHOTO_EDGE });
  });
});
