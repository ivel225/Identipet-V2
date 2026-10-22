import { describe, expect, it } from "vitest";
import {
  compareReportRows,
  dateInPeriod,
  filterSuffix,
  instantInPeriod,
  NO_FILTERS,
  parseReportFilters,
} from "@/lib/reports/filters";

/**
 * Which slice of the register an export covers. A filter that was asked for
 * and not understood must be refused — an export that quietly covered every
 * barangay when one was asked for is wrong in a way nobody notices.
 */

const BARANGAY = "b1000000-0000-4000-8000-000000000001";
const parse = (query: string) => parseReportFilters(new URLSearchParams(query));

describe("parseReportFilters", () => {
  it("accepts no filters at all", () => {
    expect(parse("")).toEqual({ ok: true, filters: NO_FILTERS });
  });

  it("accepts a barangay, a year and a month together", () => {
    expect(parse(`barangay=${BARANGAY}&year=2026&month=9`)).toEqual({
      ok: true,
      filters: { barangayId: BARANGAY, year: 2026, month: 9 },
    });
  });

  it.each([
    ["barangay=Carmen", /barangay/i],
    ["year=26", /four-digit/i],
    ["year=2026&month=13", /1 to 12/],
    ["year=2026&month=0", /1 to 12/],
    ["month=3", /year/i],
  ])("refuses %s", (query, message) => {
    const result = parse(query);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(message);
  });
});

describe("periods", () => {
  const september = { barangayId: null, year: 2026, month: 9 };

  it("matches a date by year and month", () => {
    expect(dateInPeriod("2026-09-30", september)).toBe(true);
    expect(dateInPeriod("2026-10-01", september)).toBe(false);
    expect(dateInPeriod("2025-09-15", september)).toBe(false);
    expect(dateInPeriod(null, september)).toBe(false);
  });

  it("lets everything through with no period", () => {
    expect(dateInPeriod(null, NO_FILTERS)).toBe(true);
  });

  it("reads an instant on the pilot city's calendar, not UTC's", () => {
    // 16:30 UTC on 30 September is 00:30 on 1 October in Cagayan de Oro.
    expect(instantInPeriod("2026-09-30T16:30:00Z", september)).toBe(false);
    expect(instantInPeriod("2026-09-30T15:30:00Z", september)).toBe(true);
  });
});

describe("compareReportRows", () => {
  it("sorts by barangay, then by name, with no barangay last", () => {
    const rows = [
      { barangay: "", name: "Ana" },
      { barangay: "Barangay Lapasan", name: "Zed" },
      { barangay: "Barangay Carmen", name: "bea" },
      { barangay: "Barangay Carmen", name: "Al" },
    ].sort(compareReportRows);
    expect(rows.map((r) => `${r.barangay}/${r.name}`)).toEqual([
      "Barangay Carmen/Al",
      "Barangay Carmen/bea",
      "Barangay Lapasan/Zed",
      "/Ana",
    ]);
  });
});

describe("filterSuffix", () => {
  it("names the slice in the file name", () => {
    expect(filterSuffix({ barangayId: BARANGAY, year: 2026, month: 3 }, "Barangay Carmen")).toBe(
      "-barangay-carmen-2026-03",
    );
    expect(filterSuffix({ barangayId: null, year: 2025, month: null }, null)).toBe("-2025");
    expect(filterSuffix(NO_FILTERS, null)).toBe("");
  });
});
