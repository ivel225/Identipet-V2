import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE_SIZE } from "@identipet/domain";
import {
  changeListView,
  forgetListViews,
  pageAfterReset,
  pageWithPhoneRecords,
  recallListView,
  rememberListView,
  serverPageRange,
  sliceOfflinePage,
} from "../src/list-source";

/**
 * Item 3 of the revision brief, phone side: numbered pages on every list, the
 * shared page size, offline totals that include records saved on this phone,
 * a page that resets when the search or filters change, and one that is still
 * there after Back from a record.
 */

const ids = (n: number, prefix = "row") =>
  Array.from({ length: n }, (_, i) => `${prefix}-${i + 1}`);

describe("the shared page size", () => {
  it("pages saved data in the one default of 20", () => {
    const page = sliceOfflinePage(ids(45), 1);
    expect(page.rows).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(page.pageCount).toBe(3);
  });
});

describe("records saved on this phone, offline", () => {
  it("count in the total and the page numbers", () => {
    const page = pageWithPhoneRecords(ids(3, "draft"), ids(40, "saved"), 1);
    expect(page.total).toBe(43);
    expect(page.pageCount).toBe(3);
    // Waiting records come first, so they are never pushed off page 1.
    expect(page.rows.slice(0, 3)).toEqual([
      { source: "phone", row: "draft-1" },
      { source: "phone", row: "draft-2" },
      { source: "phone", row: "draft-3" },
    ]);
    expect(page.rows[3]).toEqual({ source: "saved", row: "saved-1" });
  });

  it("fill the last page from the saved copy", () => {
    const last = pageWithPhoneRecords(ids(3, "draft"), ids(40, "saved"), 3);
    expect(last.page).toBe(3);
    expect(last.rows.map((r) => r.row)).toEqual(["saved-38", "saved-39", "saved-40"]);
  });

  it("make a page of their own when nothing else is saved", () => {
    const page = pageWithPhoneRecords(ids(2, "draft"), [], 1);
    expect(page.total).toBe(2);
    expect(page.pageCount).toBe(1);
  });
});

describe("the range line under a server page", () => {
  it("reads the range from the page the server sent", () => {
    expect(serverPageRange(3, 10, 20, 183)).toBe("Showing 41–60 of 183");
  });

  it("ends at the total on the last page", () => {
    expect(serverPageRange(10, 10, 3, 183)).toBe("Showing 181–183 of 183");
  });

  it("says nothing is shown for an empty list", () => {
    expect(serverPageRange(1, 1, 0, 0)).toBe("Showing 0–0 of 0");
  });
});

describe("the page resets when the search or filters change", () => {
  const start = { query: "san", filters: { barangay: "b1", status: "all" }, page: 4 };

  it("goes back to page 1 on a new search", () => {
    expect(changeListView(start, { query: "sant" }).page).toBe(1);
  });

  it("goes back to page 1 on a new filter", () => {
    expect(changeListView(start, { filters: { barangay: "b2", status: "all" } }).page).toBe(1);
  });

  it("keeps the page when nothing really changed", () => {
    expect(changeListView(start, { query: "san" }).page).toBe(4);
    expect(changeListView(start, { filters: { barangay: "b1", status: "all" } }).page).toBe(4);
  });

  it("resets a client-paged list only when its key changes, not when it first mounts", () => {
    expect(pageAfterReset("due:", "due:", 3)).toBe(3);
    expect(pageAfterReset("due:", "due:b7", 3)).toBe(1);
  });
});

describe("the page is still there after Back from a record", () => {
  it("restores the search, filters and page when the list mounts again", () => {
    forgetListViews();
    const initial = { query: "", filters: { barangay: "", status: "all" }, page: 1 };
    rememberListView("me:owners", { ...initial, query: "dela", page: 3 });
    // Opening a record unmounts the list; Back mounts a new one.
    expect(recallListView("me:owners", initial)).toEqual({ ...initial, query: "dela", page: 3 });
  });

  it("is kept per account and per list", () => {
    forgetListViews();
    const initial = { query: "", filters: null, page: 1 };
    rememberListView("me:owners", { ...initial, page: 5 });
    expect(recallListView("someone-else:owners", initial).page).toBe(1);
    expect(recallListView("me:pets", initial).page).toBe(1);
  });

  it("is forgotten on sign-out", () => {
    rememberListView("me:owners", { query: "x", filters: null, page: 2 });
    forgetListViews();
    expect(recallListView("me:owners", { query: "", filters: null, page: 1 }).page).toBe(1);
  });
});

describe("every phone list uses the numbered pager", () => {
  const read = (path: string) => readFileSync(join(__dirname, "../src", path), "utf8");
  const LISTS = [
    "screens/OwnersScreen.tsx",
    "screens/PetsScreen.tsx",
    "screens/PetForHouseholdScreen.tsx",
    "screens/SearchScreen.tsx",
    "screens/QueueScreen.tsx",
    "screens/DueScreen.tsx",
    "screens/ArchiveScreen.tsx",
    "screens/AuditScreen.tsx",
    "screens/UsersScreen.tsx",
    "screens/TagStorageScreen.tsx",
    "screens/MapScreen.tsx",
    "screens/RecordScreens.tsx",
    "components/registrations-card.tsx",
  ];

  it.each(LISTS)("%s shows page numbers and the range", (file) => {
    // PageFooter directly, or Paged (the footer plus the page state).
    expect(read(file)).toMatch(/<(PageFooter|Paged)[\s>]/);
  });

  it.each(LISTS)("%s has no infinite scroll, 'load more' or 'show older'", (file) => {
    const code = read(file);
    expect(code).not.toMatch(/onEndReached|[Ll]oad more|Show \$\{[^}]*\} older/);
  });

  it("asks the server for one page at a time, never a whole list cut on the phone", () => {
    for (const file of ["screens/OwnersScreen.tsx", "screens/PetsScreen.tsx"]) {
      expect(read(file), file).toMatch(/fetch(Owners|Pets)\(\s*\{[\s\S]*?page[,\s]/);
    }
    expect(read("screens/SearchScreen.tsx")).not.toContain(".slice(0, PER_KIND)");
  });
});
