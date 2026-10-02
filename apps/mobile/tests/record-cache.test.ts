import { describe, expect, it, vi } from "vitest";

/**
 * The saved-copy cache's own arithmetic.
 *
 * The encryption itself is the platform's (AES-GCM in expo-crypto); what this
 * app adds is the text conversion either side of it and the rules for what is
 * kept. A conversion that quietly assumed Latin-1 would turn "Peñaranda" into
 * something no household would recognise, and a prune that kept too much
 * would turn a working memory into a copy of the register.
 */

vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }));
vi.mock("expo-secure-store", () => ({}));
vi.mock("expo-crypto", () => ({}));

const { pruneIndex, utf8Decode, utf8Encode } = await import("../src/record-cache");

describe("text either side of the cipher", () => {
  it.each(["Maria Santos", "Peñaranda", "Ma. Luz Dela Cruz – Carmen", "🐕 Bantay"])(
    "round-trips %s",
    (text) => {
      expect(utf8Decode(utf8Encode(text))).toBe(text);
    },
  );

  it("is real UTF-8, not Latin-1", () => {
    expect([...utf8Encode("ñ")]).toEqual([0xc3, 0xb1]);
  });
});

describe("what is kept", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 100 * DAY;

  it("drops anything a week old", () => {
    const kept = pruneIndex(
      {
        "pet:fresh": { savedAt: NOW - DAY, sealed: "a" },
        "pet:stale": { savedAt: NOW - 7 * DAY, sealed: "b" },
      },
      NOW,
    );
    expect(Object.keys(kept)).toEqual(["pet:fresh"]);
  });

  it("keeps only the thirty most recently opened", () => {
    const index = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [
        `owner:${i}`,
        { savedAt: NOW - i * 1000, sealed: "x" },
      ]),
    );
    const kept = pruneIndex(index, NOW);
    expect(Object.keys(kept)).toHaveLength(30);
    expect(kept["owner:0"]).toBeDefined();
    expect(kept["owner:39"]).toBeUndefined();
  });
});
