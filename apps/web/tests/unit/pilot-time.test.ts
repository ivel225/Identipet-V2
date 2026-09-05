import { describe, expect, it } from "vitest";
import { isAfterPilotToday, pilotToday, PILOT_UTC_OFFSET_MINUTES } from "@identipet/domain";

/**
 * The eight hours a day when UTC and Cagayan de Oro disagree about the date.
 *
 * `vaccination_records.date_administered` and `pets.birth_date` are both "not
 * in the future", and both asked UTC. The city is UTC+8, so from local midnight
 * until eight in the morning — 16:00 to 23:59 UTC the day before — today had
 * not happened yet as far as the server was concerned, and a dose given this
 * morning was refused with "must be a real date that is not in the future".
 *
 * Nothing in the suite could see it. The two answers agree for sixteen hours
 * out of twenty-four, so a test that asks the wall clock is green whenever it
 * happens to run and would go red only on a run started before eight — where it
 * would read as a flake rather than as the defect.
 *
 * So every test here STANDS at a chosen instant instead of asking what time it
 * is. That is the whole reason `pilotToday` and `isAfterPilotToday` take a
 * clock.
 */

/** 23:00 UTC on the 5th — which is 07:00 on the 6th in Cagayan de Oro. */
const EARLY_MORNING_LOCAL = Date.parse("2026-09-05T23:00:00Z");

/** 04:00 UTC on the 5th — midday on the 5th locally. The two agree here. */
const MIDDAY_LOCAL = Date.parse("2026-09-05T04:00:00Z");

describe("what day it is where the register is used", () => {
  it("is the local date, not the server's, inside the eight-hour window", () => {
    expect(new Date(EARLY_MORNING_LOCAL).toISOString().slice(0, 10)).toBe("2026-09-05");
    expect(pilotToday(EARLY_MORNING_LOCAL)).toBe("2026-09-06");
  });

  it("agrees with UTC for the other sixteen hours", () => {
    expect(pilotToday(MIDDAY_LOCAL)).toBe("2026-09-05");
  });

  it("is eight hours ahead, which is the fact everything else rests on", () => {
    expect(PILOT_UTC_OFFSET_MINUTES).toBe(480);
  });
});

describe("a date that must not be in the future", () => {
  /**
   * The defect, stated as the case that used to fail.
   *
   * A clinic at seven in the morning records a dose given today — the 6th
   * locally. The old rule compared midnight UTC of the 6th against a clock
   * reading 23:00 UTC on the 5th and called it the future.
   */
  it("accepts today's local date during the early morning", () => {
    expect(isAfterPilotToday("2026-09-06", EARLY_MORNING_LOCAL)).toBe(false);
  });

  it("still refuses tomorrow's local date during the early morning", () => {
    // The fix must not become "accept anything close enough". A dose cannot be
    // recorded before it is given, and a birth date cannot be tomorrow.
    expect(isAfterPilotToday("2026-09-07", EARLY_MORNING_LOCAL)).toBe(true);
  });

  it("accepts yesterday, which is most of what gets recorded", () => {
    expect(isAfterPilotToday("2026-09-05", EARLY_MORNING_LOCAL)).toBe(false);
  });

  it("refuses tomorrow at midday, where UTC and local agree anyway", () => {
    expect(isAfterPilotToday("2026-09-06", MIDDAY_LOCAL)).toBe(true);
    expect(isAfterPilotToday("2026-09-05", MIDDAY_LOCAL)).toBe(false);
  });

  /**
   * A malformed value is not "in the future".
   *
   * The caller's own format check is what refuses it, and answering true here
   * would attach a wrong reason to a right refusal — the person would be told
   * their date is in the future when what is wrong is that it is not a date.
   */
  it("does not call a malformed value future", () => {
    expect(isAfterPilotToday("not-a-date", MIDDAY_LOCAL)).toBe(false);
    expect(isAfterPilotToday("", MIDDAY_LOCAL)).toBe(false);
  });

  /**
   * The boundary, on both sides of local midnight.
   *
   * 15:59:59 UTC is 23:59:59 on the 5th locally; one second later it is the
   * 6th. The date a clinic may record changes exactly there and nowhere else.
   */
  it("changes over at local midnight, not at UTC midnight", () => {
    const justBefore = Date.parse("2026-09-05T15:59:59Z");
    const justAfter = Date.parse("2026-09-05T16:00:00Z");

    expect(pilotToday(justBefore)).toBe("2026-09-05");
    expect(pilotToday(justAfter)).toBe("2026-09-06");

    expect(isAfterPilotToday("2026-09-06", justBefore)).toBe(true);
    expect(isAfterPilotToday("2026-09-06", justAfter)).toBe(false);
  });
});
