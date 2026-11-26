import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { REGISTRATION_FORBIDDEN_MESSAGE, type DeviceSession } from "@identipet/domain";
import type { QueueItem } from "../src/outbox";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn().mockResolvedValue(null),
  setItemAsync: vi.fn().mockResolvedValue(undefined),
  deleteItemAsync: vi.fn().mockResolvedValue(undefined),
}));

const { viewerCan } = await import("../src/auth");
const { formatCoordinate, openDirectionsUrl } = await import("../src/location-link");
const {
  UNKNOWN_TAG_FIELD_MESSAGE,
  canCorrect,
  describeIdentification,
  describeOffline,
  reasonText,
} = await import("../src/field-access-copy");

function sessionFor(
  role: DeviceSession["role"],
  capabilities: DeviceSession["capabilities"],
): DeviceSession {
  return {
    accessToken: "token",
    refreshToken: "refresh",
    expiresAt: Date.now() + 60_000,
    profileId: "profile-1",
    displayName: "Field Officer",
    role,
    capabilities,
  };
}

function readMobile(relPath: string): string {
  return readFileSync(resolve(__dirname, "..", relPath), "utf8");
}

describe("field personnel capability gating", () => {
  it("keeps field personnel read-only for registration while allowing exact household location", () => {
    expect(viewerCan(null, "field_personnel", "view_exact_location")).toBe(true);
    expect(viewerCan(null, "field_personnel", "register_records")).toBe(false);
    expect(viewerCan(null, "field_personnel", "edit_verified_records")).toBe(false);
    expect(viewerCan(null, "field_personnel", "manage_tags")).toBe(false);
    expect(viewerCan(null, "field_personnel", "view_aggregate_map")).toBe(false);

    expect(viewerCan(null, "veterinary_staff", "register_records")).toBe(true);
    expect(viewerCan(null, "veterinary_staff", "view_exact_location")).toBe(true);
    expect(viewerCan(null, "administrator", "register_records")).toBe(true);
  });

  it("prefers server-computed session capabilities over static role defaults", () => {
    const restrictedVet = sessionFor("veterinary_staff", ["view_exact_location"]);
    expect(viewerCan(restrictedVet, "veterinary_staff", "register_records")).toBe(false);

    const grantedField = sessionFor("field_personnel", ["view_exact_location", "register_records"]);
    expect(viewerCan(grantedField, "field_personnel", "register_records")).toBe(true);
  });
});

describe("exact household location helpers", () => {
  it("formats coordinates and builds Google Maps directions links", () => {
    expect(formatCoordinate(8.454241)).toBe("8.45424");
    expect(formatCoordinate(124.631896)).toBe("124.63190");
    expect(openDirectionsUrl(8.45424, 124.6319)).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=8.45424,124.6319",
    );
  });
});

describe("unknown tag messages without register_records", () => {
  it("directs field staff to ask Veterinary Staff on offline register and delayed resolution lookups", () => {
    expect(UNKNOWN_TAG_FIELD_MESSAGE).toBe(
      "Not registered. Ask Veterinary Staff to register this pet.",
    );

    const offlineText = describeOffline(
      { resolution: { result: "unknown" }, asOf: Date.now() },
      false,
    );
    expect(offlineText).toContain(UNKNOWN_TAG_FIELD_MESSAGE);

    expect(describeIdentification({ result: "unknown" }, false)).toBe(
      `Checked when it reached the office: ${UNKNOWN_TAG_FIELD_MESSAGE}`,
    );
    expect(describeIdentification({ result: "unknown" }, true)).toBe(
      "Checked when it reached the office: this tag is not registered in IdentiPet.",
    );
  });
});

describe("forbidden queue item handling", () => {
  it("disables fix-and-resend for forbidden or non-registerable items and shows clear guidance", () => {
    const baseItem: QueueItem = {
      version: 2,
      operation: {
        clientOperationId: "00000000-0000-4000-8000-000000000001",
        entity: "owner_draft",
        capturedAt: Date.now(),
        payload: {
          firstName: "Ana",
          middleName: "",
          lastName: "Cruz",
          contactNumber: "",
          email: "",
          addressLine: "Purok 1",
          barangayId: "",
        },
      },
      queuedAt: new Date().toISOString(),
      localSavedAt: new Date().toISOString(),
      state: "failed",
      attempts: 1,
      attemptLog: [],
      nextAttemptAt: 0,
      needsAttention: true,
      lastError: REGISTRATION_FORBIDDEN_MESSAGE,
    };

    expect(canCorrect({ ...baseItem, reason: "forbidden" }, true)).toBe(false);
    expect(canCorrect({ ...baseItem, reason: "invalid_payload" }, false)).toBe(false);
    expect(canCorrect({ ...baseItem, reason: "invalid_payload" }, true)).toBe(true);
    expect(reasonText("forbidden")).toContain("discard it or ask the office");
  });
});

describe("mobile screen capability & location wiring", () => {
  it("gates Map tab, overlays, menu items, queue fixes, and registration buttons by capability", () => {
    const appSource = readMobile("App.tsx");
    expect(appSource).toContain('capability: "view_aggregate_map"');
    expect(appSource).toContain('viewerCan(session, role, "register_records")');
    expect(appSource).toContain('viewerCan(session, role, "edit_verified_records")');
    expect(appSource).toContain('overlay === "capture" && record === null && canRegister');
    expect(appSource).toContain("visibleTabs.map");

    const menuSource = readMobile("src/components/account-menu.tsx");
    expect(menuSource).toContain('capability: "register_records"');
    expect(menuSource).toContain('viewerCan(session, role ?? "field_personnel", e.capability)');

    const homeSource = readMobile("src/screens/HomeScreen.tsx");
    expect(homeSource).toContain('viewerCan(session, role, "register_records")');
    expect(homeSource).toContain('viewerCan(session, role, "view_aggregate_map")');
    expect(homeSource).toContain("Ask Veterinary Staff to");
    expect(homeSource).not.toContain("capture new registration drafts");
    expect(homeSource).not.toContain("successful scan");

    const ownersSource = readMobile("src/screens/OwnersScreen.tsx");
    expect(ownersSource).toContain('viewerCan(session, role, "register_records")');
    expect(ownersSource).toContain("Location recorded");

    const petsSource = readMobile("src/screens/PetsScreen.tsx");
    expect(petsSource).toContain('viewerCan(session, role, "register_records")');

    const searchSource = readMobile("src/screens/SearchScreen.tsx");
    expect(searchSource).toContain("Location recorded");

    const scanSource = readMobile("src/screens/ScanScreen.tsx");
    expect(scanSource).toContain('viewerCan(session, role, "register_records")');
    expect(scanSource).toContain('viewerCan(session, role, "manage_tags")');
    expect(scanSource).toContain('viewerCan(session, role, "view_exact_location")');
    expect(scanSource).toContain("fetchHouseholdLocation");
    expect(scanSource).toContain("openDirectionsUrl");

    const recordSource = readMobile("src/screens/RecordScreens.tsx");
    expect(recordSource).toContain("fetchHouseholdLocation");
    expect(recordSource).toContain("openDirectionsUrl");
    expect(recordSource).toContain('viewerCan(petSession, role, "edit_verified_records")');
    expect(recordSource).toContain('viewerCan(session, role, "register_records")');
    expect(recordSource).toContain("canViewAggregateMap && onShowOnMap");

    const queueSource = readMobile("src/screens/QueueScreen.tsx");
    expect(queueSource).toContain(
      'viewerCan(session, role ?? "field_personnel", "register_records")',
    );
    expect(queueSource).toContain("canCorrect(item, canRegister)");
    expect(queueSource).toContain("describeIdentification(item.identification, canRegister)");
  });
});
