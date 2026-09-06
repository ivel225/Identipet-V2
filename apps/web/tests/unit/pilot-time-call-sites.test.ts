import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pilotTimestampOf } from "@identipet/domain";
import { stampFor } from "@/lib/reports/csv";

/**
 * The two places that show a TIME rather than a date, and did so in UTC.
 *
 * `pilot-time.test.ts` proves the formatter is right. This proves it is
 * REACHED — which is the half that was actually broken, and the half a
 * formatter test can never say anything about.
 *
 * Both defects had the same shape and the same reason for surviving: the two
 * clocks agree for sixteen hours out of twenty-four, so any test that asks the
 * wall clock passes whenever it happens to run, and fails only on a run started
 * in the early shift — where it reads as a flake rather than as the defect. So
 * these stand at a chosen instant instead of asking what time it is.
 */

/** 23:00 UTC on the 6th — 07:00 on the 7th in Cagayan de Oro. */
const EARLY_SHIFT = new Date("2026-09-06T23:00:00Z");

describe("the CSV export filename", () => {
  it("carries the day the office is actually having", () => {
    /*
      This was `date.toISOString()`, so an export made at seven in the morning
      was named with YESTERDAY's date. An office that files exports by day files
      one under the wrong day, and the only thing that says otherwise is inside
      the file.
    */
    expect(stampFor(EARLY_SHIFT)).toBe("2026-09-07T0700");
  });

  it("stays filename-safe", () => {
    // No colon, no space: this goes into a Content-Disposition header and onto
    // a Windows filesystem, neither of which tolerates the display form.
    const stamp = stampFor(EARLY_SHIFT);

    expect(stamp).not.toMatch(/[:\s]/);
    expect(stamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{4}$/);
  });

  it("agrees with the formatter rather than reimplementing it", () => {
    // Two spellings of the same rule is how the first four of these got in.
    expect(stampFor(EARLY_SHIFT)).toBe(
      pilotTimestampOf(EARLY_SHIFT.getTime())!.replace(" ", "T").replace(":", ""),
    );
  });

  it("does not fall over on an unreadable date", () => {
    // A report is not worth failing to export because a clock was odd.
    expect(stampFor(new Date(Number.NaN))).toBe("unknown");
  });
});

describe("the dashboard's recent scans", () => {
  /**
   * Read as source, because the value is rendered inside a Server Component
   * that pulls in `server-only` and the repository, neither of which loads in a
   * test process. What is being prevented is the line being WRITTEN the old
   * way — and the old way was one call to `toISOString`.
   *
   * It matters here more than it would elsewhere: the "scans today" figure on
   * the same screen comes from `pilotDayStartInstant`, so a UTC list under a
   * Manila count makes the page disagree with itself for the first eight hours
   * of every working day.
   */
  const dashboard = readFileSync(join(import.meta.dirname, "../../src/app/(app)/page.tsx"), "utf8");

  it("formats the scan time on the pilot's clock", () => {
    expect(dashboard).toContain("pilotTimestampOf(scan.occurredAt)");
  });

  it("does not render a raw UTC timestamp anywhere", () => {
    expect(dashboard, "the dashboard is formatting an instant as UTC again").not.toMatch(
      /toISOString\(\)/,
    );
  });

  it("is reading the file it thinks it is", () => {
    // A path typo would make both assertions above vacuous.
    expect(dashboard).toContain("Recent scans");
    expect(dashboard.length).toBeGreaterThan(1000);
  });
});
