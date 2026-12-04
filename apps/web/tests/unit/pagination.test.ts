import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE_SIZE, formatPageRange, getPageItems } from "@identipet/domain";

describe("shared pagination logic", () => {
  it("defines a single 20-row default", () => {
    expect(DEFAULT_PAGE_SIZE).toBe(20);
  });

  it("keeps first, last and nearby pages with ellipses between gaps", () => {
    expect(getPageItems(1, 9)).toEqual([1, 2, 3, "ellipsis", 9]);
    expect(getPageItems(5, 9)).toEqual([1, "ellipsis", 4, 5, 6, "ellipsis", 9]);
    expect(getPageItems(9, 9)).toEqual([1, "ellipsis", 7, 8, 9]);
  });

  it("formats the visible range and handles an empty result", () => {
    expect(formatPageRange(2, 20, 183)).toBe("Showing 21–40 of 183");
    expect(formatPageRange(1, 20, 0)).toBe("Showing 0–0 of 0");
    expect(formatPageRange(99, 20, 183)).toBe("Showing 181–183 of 183");
  });
});
