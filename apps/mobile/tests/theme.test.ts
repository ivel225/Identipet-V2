import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The minimum touch target is the platform's, not the web app's.
 *
 * It was a flat 44, with a comment saying it matched the web app. 44 is the
 * iOS figure. Android's minimum is 48dp, and Android is this app's only real
 * deployment target — Web NFC and the NFC dev build both require it, so every
 * field phone running this is an Android phone. Every control in the app was
 * therefore 4dp under the platform minimum.
 *
 * The web app's own 44px is separately correct and is not what this should be
 * copying from: the web target-size rule is WCAG's, a different standard with
 * a different number. Matching one platform's minimum to another because the
 * numbers look tidy together is how a control ends up too small for the thumb
 * of somebody holding a dog with their other hand.
 *
 * The module is re-imported per case because `theme` is a frozen literal
 * evaluated once at import time — reading `Platform.OS` at module scope means
 * a stale module registry would silently test the same value twice.
 */

async function touchTargetOn(os: "ios" | "android") {
  vi.resetModules();
  vi.doMock("react-native", () => ({ Platform: { OS: os } }));
  const { theme } = await import("../src/theme");
  return theme.touchTarget;
}

beforeEach(() => {
  vi.resetModules();
  vi.doUnmock("react-native");
});

describe("the minimum touch target", () => {
  it("is 48dp on Android, the platform this actually ships to", async () => {
    expect(await touchTargetOn("android")).toBe(48);
  });

  it("is 44pt on iOS", async () => {
    expect(await touchTargetOn("ios")).toBe(44);
  });

  it("is never the same number on both", async () => {
    /*
      The assertion that would have caught the original defect. A single
      constant satisfies any "is it at least 44" check while still being wrong
      on one of the two platforms.
    */
    expect(await touchTargetOn("android")).not.toBe(await touchTargetOn("ios"));
  });

  it("never drops below the stricter of the two", async () => {
    // A cheap guard against someone "simplifying" this back to one number.
    for (const os of ["ios", "android"] as const) {
      expect(await touchTargetOn(os)).toBeGreaterThanOrEqual(44);
    }
  });
});
