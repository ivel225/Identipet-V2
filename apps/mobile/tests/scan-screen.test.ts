import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));

const { planOfflineScanBanners } = await import("../src/offline-register");
const SCAN_SOURCE = readFileSync(join(__dirname, "../src/screens/ScanScreen.tsx"), "utf8");

describe("ScanScreen offline identification & StockTagLink refresh (audit items 6 & 9)", () => {
  it("never shows 'Identification unavailable offline' alongside a known offline identification", () => {
    const knownFound = {
      asOf: Date.now() - 60_000,
      resolution: {
        result: "known" as const,
        pet: {
          petId: "p1",
          name: "Doggy",
          species: "dog" as const,
          breed: "Aspin",
          color: "brown",
          distinguishingMarks: null,
          registrationStatus: "verified" as const,
          vaccinationStanding: "current" as const,
          owner: null,
        },
      },
    };
    const plan = planOfflineScanBanners(knownFound, "saved", "offline");
    expect(plan).toEqual({
      showIdentified: true,
      showNotSaved: false,
      showUnidentifiedOffline: false,
      suppressServerError: true,
    });
  });

  it("shows a single unidentified-offline banner and suppresses generic server error for unknown offline tags", () => {
    const unknownFound = {
      asOf: Date.now() - 60_000,
      resolution: { result: "unknown" as const },
    };
    expect(planOfflineScanBanners(unknownFound, "saved", "offline")).toEqual({
      showIdentified: false,
      showNotSaved: false,
      showUnidentifiedOffline: true,
      suppressServerError: true,
    });
    // Typed offline lookup (no scanLog queued) also suppresses 'Cannot reach the server'.
    expect(planOfflineScanBanners(unknownFound, null, "offline")).toEqual({
      showIdentified: false,
      showNotSaved: false,
      showUnidentifiedOffline: true,
      suppressServerError: true,
    });
  });

  it("wires planOfflineScanBanners, offline typed Tag ID lookup, and StockTagLink refresh into ScanScreen", () => {
    expect(SCAN_SOURCE).toContain("planOfflineScanBanners(");
    expect(SCAN_SOURCE).toContain("identifyLabelOffline(staffScope, payload)");
    expect(SCAN_SOURCE).toContain(
      "onLinked: (_pet, linkedLabel) => void refreshAfterStockLink(linkedLabel)",
    );
    expect(SCAN_SOURCE).toContain("onLinked={link.onLinked}");
    expect(SCAN_SOURCE).not.toContain("so the animal was not");
  });
});
