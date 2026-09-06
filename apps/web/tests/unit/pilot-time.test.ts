import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PILOT_UTC_OFFSET_MINUTES,
  isAfterPilotToday,
  pilotDateOf,
  pilotDateWithin,
  pilotDayStartInstant,
  pilotTimestampOf,
  pilotToday,
} from "@identipet/domain";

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

/**
 * "Scans today" is a question about the working day in Cagayan de Oro.
 *
 * The dashboard computed the boundary as `new Date(); setHours(0, 0, 0, 0)` —
 * midnight wherever the process thought it was. On a UTC container that is
 * eight in the morning locally, so the figure started at eight and missed the
 * early round; before eight it reached back past the whole of yesterday's
 * working day and counted that instead. It also made the number depend on the
 * host's `TZ`, so a developer's machine and the container disagreed.
 */
describe("when the pilot's day starts", () => {
  /*
    Run with the process somewhere OTHER than the pilot's timezone.

    This is not decoration. The machine this was written on is set to UTC+8 —
    the same offset as Manila — so the broken implementation and the correct
    one returned the identical instant here, and the first version of these
    tests passed with the guard deliberately broken. The mutation checker said
    SURVIVED, which is the only reason it was noticed.

    That is also exactly how the defect would have shipped: invisible on a
    developer's machine in the Philippines, wrong the moment it runs on a UTC
    container. The property being asserted is therefore "independent of the
    host's clock", and the only way to assert it is to move the host's clock.
  */
  const hostZone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "UTC";
  });
  afterAll(() => {
    process.env.TZ = hostZone;
  });

  it("is local midnight, which is 16:00 UTC the day before", () => {
    expect(pilotDayStartInstant(MIDDAY_LOCAL)).toBe("2026-09-04T16:00:00.000Z");
  });

  it("has already rolled over at seven in the morning, locally", () => {
    // The old rule would still have been counting from 08:00 on the 5th.
    expect(pilotDayStartInstant(EARLY_MORNING_LOCAL)).toBe("2026-09-05T16:00:00.000Z");
  });

  it("gives the same answer from a host on the other side of the world", () => {
    process.env.TZ = "America/New_York";
    expect(pilotDayStartInstant(MIDDAY_LOCAL)).toBe("2026-09-04T16:00:00.000Z");
    process.env.TZ = "UTC";
  });

  it("places an early-morning scan on the day it happened locally", () => {
    // 22:30 UTC on the 5th is 06:30 on the 6th in Cagayan de Oro.
    expect(pilotDateOf("2026-09-05T22:30:00Z")).toBe("2026-09-06");
    expect(new Date("2026-09-05T22:30:00Z").toISOString().slice(0, 10)).toBe("2026-09-05");
  });

  it("returns null for something that is not an instant", () => {
    expect(pilotDateOf("not-a-time")).toBeNull();
  });
});

/**
 * Filtering by the date something was registered ON.
 *
 * The map's "registered from / to" filters sliced ten characters off a UTC
 * timestamp, which gives the UTC date. The pilot is UTC+8, so everything
 * recorded between midnight and eight in the morning local time was filed
 * under the previous day — and a planner asking for "registered from the 6th"
 * lost all of it, with the map simply showing fewer pins and no explanation.
 *
 * Early field work and an overnight outbox drain both land in that window,
 * which is what makes it the ordinary case rather than an edge one.
 */
describe("pilotDateWithin", () => {
  // 02:00 on 6 September in Cagayan de Oro, which is still the 5th in UTC.
  const earlyOnTheSixth = "2026-09-05T18:00:00Z";

  it("counts an early-morning registration as that local day", () => {
    expect(earlyOnTheSixth.slice(0, 10)).toBe("2026-09-05"); // what it used to compare
    expect(pilotDateOf(earlyOnTheSixth)).toBe("2026-09-06"); // what it means locally

    expect(pilotDateWithin(earlyOnTheSixth, "2026-09-06", undefined)).toBe(true);
    expect(pilotDateWithin(earlyOnTheSixth, undefined, "2026-09-06")).toBe(true);
    expect(pilotDateWithin(earlyOnTheSixth, "2026-09-06", "2026-09-06")).toBe(true);
  });

  it("excludes it from the day it merely looks like in UTC", () => {
    expect(pilotDateWithin(earlyOnTheSixth, "2026-09-05", "2026-09-05")).toBe(false);
  });

  it("is inclusive at both ends", () => {
    const noon = "2026-09-06T04:00:00Z"; // midday in Manila
    expect(pilotDateWithin(noon, "2026-09-06", "2026-09-06")).toBe(true);
    expect(pilotDateWithin(noon, "2026-09-07", undefined)).toBe(false);
    expect(pilotDateWithin(noon, undefined, "2026-09-05")).toBe(false);
  });

  it("matches everything when no range is given", () => {
    expect(pilotDateWithin(earlyOnTheSixth)).toBe(true);
  });

  it("puts an unreadable instant outside every range, not inside all of them", () => {
    // A row whose timestamp cannot be read must not appear in a result that
    // claims to be a specific span of days.
    expect(pilotDateWithin("not a timestamp", "2026-09-01", "2026-12-31")).toBe(false);
    expect(pilotDateWithin("not a timestamp")).toBe(false);
  });
});

describe("an instant shown as a time of day", () => {
  /**
   * `pilotDateOf` answers "which day", which is enough for a record carrying a
   * date. Two places showed a TIME, and both showed UTC.
   *
   * The dashboard's "Recent scans" list rendered
   * `new Date(occurredAt).toISOString()`, and the "scans today" figure directly
   * above it is computed from `pilotDayStartInstant`. So the page contradicted
   * itself for the first eight hours of every working day: a count that said
   * three, over a list dated yesterday.
   */
  it("reads as the wall clock does in Cagayan de Oro", () => {
    // 23:00 UTC on the 5th is 07:00 on the 6th locally. Both halves move.
    expect(pilotTimestampOf("2026-09-05T23:00:00Z")).toBe("2026-09-06 07:00");
  });

  it("puts an early scan on TODAY, not yesterday", () => {
    /*
      The half that matters most. A scan at half past midnight local is still
      the previous day in UTC, so the dashboard dated this morning's work
      yesterday — and a reader checking whether a household was visited today
      got the wrong answer from the one screen built to tell them.
    */
    expect(pilotTimestampOf("2026-09-05T16:30:00Z")).toBe("2026-09-06 00:30");
  });

  it("agrees with pilotDateOf on which day it is", () => {
    // Two functions, one rule. If they could disagree, the dashboard's count
    // and its list would be back to contradicting each other.
    for (const instant of [
      "2026-09-05T23:00:00Z",
      "2026-09-05T16:00:00Z",
      "2026-09-05T15:59:59Z",
      "2026-09-05T04:00:00Z",
    ]) {
      expect(pilotTimestampOf(instant)?.slice(0, 10), instant).toBe(pilotDateOf(instant));
    }
  });

  it("accepts epoch milliseconds, which is what the CSV stamp holds", () => {
    // The report route already has a Date. Converting it back to ISO only to
    // parse it again would be a second place for the format to drift.
    expect(pilotTimestampOf(Date.parse("2026-09-05T23:00:00Z"))).toBe("2026-09-06 07:00");
  });

  it("returns null for something that is not an instant", () => {
    // The callers fall back to showing the raw value. A thrown error would
    // take out the whole dashboard over one unreadable row.
    expect(pilotTimestampOf("not a date")).toBe(null);
    expect(pilotTimestampOf("")).toBe(null);
  });

  it("does not simply pass the instant through", () => {
    // A formatter that returned the UTC string would satisfy nothing above
    // except by accident; this pins that the offset is actually applied.
    expect(pilotTimestampOf("2026-09-05T23:00:00Z")).not.toContain("2026-09-05");
    expect(PILOT_UTC_OFFSET_MINUTES).toBe(480);
  });
});
