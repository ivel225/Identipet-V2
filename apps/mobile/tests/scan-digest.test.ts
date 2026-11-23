import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algorithm: string, data: string) =>
    createHash("sha256").update(data, "utf8").digest("hex"),
}));

const { tokenDigest } = await import("../src/scan-digest");

describe("the offline scan fingerprint", () => {
  it("is the same SHA-256 the register stores for the token", async () => {
    const token = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    expect(await tokenDigest(`identipet:v1:${token}`)).toBe(
      createHash("sha256").update(token, "utf8").digest("hex"),
    );
  });

  it("is nothing for a tag that is not an IdentiPet tag", async () => {
    expect(await tokenDigest("https://example.org")).toBeNull();
  });
});
