import { describe, expect, it } from "vitest";
import { grantExpiryDate, grantExpiryInstant, isGrantExpired } from "@identipet/domain";

/**
 * When a dated permission exception stops being in force.
 *
 * These assert the two failures this module was written after, not just that
 * the arithmetic is self-consistent:
 *
 *   * PostgreSQL reads a bare `'2026-09-10'` in a `timestamptz` as MIDNIGHT AT
 *     THE START of the 10th, so a grant "until the 10th" was refused all
 *     through the 10th;
 *   * the session rebuilt an instant by appending `T23:59:59Z` to whatever was
 *     stored, which produced an Invalid Date for the full timestamp PostgREST
 *     returns — and `NaN < now` is false, so every dated exception was treated
 *     by the interface as having no expiry at all.
 *
 * The pilot is in Cagayan de Oro, which is UTC+8 with no daylight saving.
 */

describe("converting the administrator's date to an instant", () => {
  it("is the END of the stated day in the pilot's timezone", () => {
    // 2026-09-10 23:59:59.999+08:00 is 2026-09-10 15:59:59.999Z.
    expect(grantExpiryInstant("2026-09-10")).toBe("2026-09-10T15:59:59.999Z");
  });

  it("is not midnight at the start of it, which is what the column used to hold", () => {
    expect(grantExpiryInstant("2026-09-10")).not.toBe("2026-09-10T00:00:00.000Z");
  });

  it("treats no expiry as no expiry", () => {
    expect(grantExpiryInstant(null)).toBeNull();
    expect(grantExpiryInstant("")).toBeNull();
  });

  /*
    A value that is not a date produces null rather than an Invalid Date. The
    defect this replaces was an Invalid Date being read as "never expires", so
    an unreadable input must not be able to become a permanent grant.
  */
  it("refuses anything that is not a plain date", () => {
    expect(grantExpiryInstant("2026-09-10T00:00:00+00:00")).toBeNull();
    expect(grantExpiryInstant("next Tuesday")).toBeNull();
    expect(grantExpiryInstant("2026-9-1")).toBeNull();
  });
});

describe("reading a stored expiry back for display", () => {
  it("round-trips to the date the administrator typed", () => {
    expect(grantExpiryDate(grantExpiryInstant("2026-09-10"))).toBe("2026-09-10");
  });

  /*
    The instant is late enough in the UTC day that a naive `slice(0, 10)` would
    still land on the 10th — but one an hour later would not, and the point of
    converting in the pilot's zone is that the answer does not depend on which
    hour it happens to be.
  */
  it("uses the pilot's day, not UTC's", () => {
    // 2026-09-10 20:30Z is already the 11th in Manila.
    expect(grantExpiryDate("2026-09-10T20:30:00.000Z")).toBe("2026-09-11");
  });

  it("passes a bare date through, so a row written before this still renders", () => {
    expect(grantExpiryDate("2026-09-10")).toBe("2026-09-10");
  });

  it("has nothing to show for no expiry", () => {
    expect(grantExpiryDate(null)).toBeNull();
  });
});

describe("whether a grant has lapsed", () => {
  const noon = (day: string) => new Date(`${day}T12:00:00+08:00`).getTime();

  it("is still in force during the stated day", () => {
    expect(isGrantExpired(grantExpiryInstant("2026-09-10"), noon("2026-09-10"))).toBe(false);
  });

  it("is in force at the last second of it", () => {
    const lastSecond = new Date("2026-09-10T23:59:59+08:00").getTime();
    expect(isGrantExpired(grantExpiryInstant("2026-09-10"), lastSecond)).toBe(false);
  });

  it("is over the next morning", () => {
    expect(isGrantExpired(grantExpiryInstant("2026-09-10"), noon("2026-09-11"))).toBe(true);
  });

  it("never lapses when there is no expiry", () => {
    expect(isGrantExpired(null, noon("2099-01-01"))).toBe(false);
  });

  /*
    A bare date is read the same way, so a row stored before the conversion
    existed is treated as the administrator meant rather than as midnight — or,
    as it was, as never.
  */
  it("reads a bare date as the end of that day too", () => {
    expect(isGrantExpired("2026-09-10", noon("2026-09-10"))).toBe(false);
    expect(isGrantExpired("2026-09-10", noon("2026-09-11"))).toBe(true);
  });

  /*
    FAILING CLOSED. The shipped defect was an unreadable value silently
    granting a permission forever; a control somebody should have had and does
    not is visible to an administrator, while a household's privacy quietly
    leaking is not.
  */
  it("counts an unreadable value as expired rather than as permanent", () => {
    expect(isGrantExpired("2026-09-04T00:00:00+00:00T23:59:59Z", noon("2026-01-01"))).toBe(true);
    expect(isGrantExpired("whenever", noon("2026-01-01"))).toBe(true);
  });
});
