import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE_SIZE } from "@identipet/domain";
import { buildSearchReturnTo, SEARCH_RESULTS_PAGE_SIZE } from "@/lib/navigation/search-return-to";

describe("global search detail return URL", () => {
  it("keeps the live search preview smaller than the shared list page size", () => {
    expect(DEFAULT_PAGE_SIZE).toBe(20);
    expect(SEARCH_RESULTS_PAGE_SIZE).toBe(5);
  });

  it("uses clamped page numbers rather than out-of-range requests", () => {
    expect(
      buildSearchReturnTo("Bantay", {
        owners: { page: 99, pageCount: 4 },
        pets: { page: 2, pageCount: 2 },
        tags: { page: 1, pageCount: 1 },
      }),
    ).toBe("/search?q=Bantay&ownersPage=4&petsPage=2");
  });

  it("keeps only the first page in the URL when every section is on page one", () => {
    expect(
      buildSearchReturnTo("Bantay", {
        owners: { page: 1, pageCount: 1 },
        pets: { page: 1, pageCount: 1 },
        tags: { page: 1, pageCount: 1 },
      }),
    ).toBe("/search?q=Bantay");
  });
});
