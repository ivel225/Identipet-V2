import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OFFLINE_PAGE_SIZE, showSavedList, sliceOfflinePage } from "../src/list-source";

describe("which list Pets and Owners show", () => {
  it("shows the server's page while online", () => {
    expect(showSavedList(false, 80, 25)).toBe(false);
  });

  it("switches to the saved register when the signal drops, even with a page already open", () => {
    // The bug: an open page of 25 kept showing instead of the 80 saved records.
    expect(showSavedList(true, 80, 25)).toBe(true);
  });

  it("keeps the open page offline when nothing has been saved on this phone yet", () => {
    expect(showSavedList(true, 0, 25)).toBe(false);
  });

  it("shows the saved (empty) state offline when there is nothing at all", () => {
    expect(showSavedList(true, 0, 0)).toBe(true);
  });
});

describe("paging offline lists at scale (audit item 3)", () => {
  it("slices 50,000 saved records into pages of the shared size without losing any", () => {
    const rows = Array.from({ length: 50_005 }, (_, i) => `pet-${i + 1}`);
    const first = sliceOfflinePage(rows, 1);
    expect(first.page).toBe(1);
    expect(OFFLINE_PAGE_SIZE).toBe(20);
    expect(first.pageCount).toBe(2501);
    expect(first.rows).toHaveLength(OFFLINE_PAGE_SIZE);
    expect(first.rows[0]).toBe("pet-1");

    const last = sliceOfflinePage(rows, 2501);
    expect(last.rows).toEqual(["pet-50001", "pet-50002", "pet-50003", "pet-50004", "pet-50005"]);

    // Clamps out-of-range page numbers safely.
    expect(sliceOfflinePage(rows, 9999).page).toBe(2501);
    expect(sliceOfflinePage(rows, 0).page).toBe(1);
    expect(sliceOfflinePage([], 3)).toEqual({ rows: [], total: 0, page: 1, pageCount: 1 });
  });

  it("wires paging into PetsScreen, OwnersScreen, and PetForHouseholdScreen (online and offline)", () => {
    for (const screen of ["PetsScreen.tsx", "OwnersScreen.tsx", "PetForHouseholdScreen.tsx"]) {
      const code = readFileSync(join(__dirname, "../src/screens", screen), "utf8");
      // Offline: this phone's waiting records and the saved copies, paged together.
      expect(code, screen).toMatch(/pageWithPhoneRecords\(\s*drafts,/);
      expect(code, screen).toContain("offlinePage.rows.map");
      expect(code, screen).toContain("<PageFooter");
    }
    const householdPicker = readFileSync(
      join(__dirname, "../src/screens/PetForHouseholdScreen.tsx"),
      "utf8",
    );
    expect(householdPicker).toMatch(
      /fetchOwners\(\s*suggesting \? \{ suggest: "1" \} : \{ q: trimmed, page \}/,
    );
  });
});
