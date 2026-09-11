import { describe, expect, it } from "vitest";
import { nfcSupportOf } from "@/lib/nfc/support";

/**
 * Why a page cannot use NFC decides what the person is told to do about it:
 * change device, or change connection. Telling someone holding Chrome on
 * Android to go and find Chrome on Android is the failure this exists to stop.
 */
describe("nfcSupportOf", () => {
  it("is supported wherever the browser exposes NDEFReader", () => {
    // A variable rather than a literal: `window` carries far more than the one
    // property the check reads, and so does this.
    const chromeOnAndroid = { isSecureContext: true, NDEFReader: class {} };
    expect(nfcSupportOf(chromeOnAndroid)).toBe("supported");
  });

  it("blames the connection when the page is not a secure context", () => {
    // Chrome withholds NDEFReader from insecure pages, so its absence here says
    // nothing about the browser.
    expect(nfcSupportOf({ isSecureContext: false })).toBe("insecure");
  });

  it("blames the browser only on a secure page without NDEFReader", () => {
    expect(nfcSupportOf({ isSecureContext: true })).toBe("unsupported");
  });
});
