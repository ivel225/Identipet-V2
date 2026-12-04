import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assignControl,
  idNeedsSave,
  idRefusedNote,
  occupiedTagReason,
} from "../src/tag-assign-stage";

/**
 * Pressing "Assign" twice must not mint two codes.
 *
 * This is the most expensive double-tap in the app. Each call issues a
 * DISTINCT payload — shown once, stored only as a SHA-256 — and the second
 * one replaces the first on screen. The first payload is then unrecoverable
 * while its tag row is live, so the animal holds a tag that reached no collar,
 * and one-live-tag-per-pet is a partial unique index, so it cannot be issued
 * another until somebody works out what happened and deactivates the orphan.
 *
 * It used to be possible, and the cause and the symptom were the same line.
 * `Stage` declared `{ kind: "issuing" }` and nothing ever constructed it, so
 * `busy={busy && stage.kind === "issuing"}` was permanently false. `Button`
 * derives `disabled` from `busy`, so the row stayed pressable — while the
 * spinner appeared on the SEARCH button instead, because `stage` was still
 * `searching` and `busy` was true. The person saw no response on the control
 * they had pressed, which is the thing that makes somebody press it again.
 */

/** Where the stages are DECLARED. */
const STAGES = readFileSync(join(__dirname, "../src/tag-assign-stage.ts"), "utf8");
/** Where the screen is actually put into them. */
const SCREEN = readFileSync(join(__dirname, "../src/components/tag-assign.tsx"), "utf8");

describe("the assign button, while a code is being issued", () => {
  it("spins on the pet that was actually pressed", () => {
    expect(assignControl("pet-a", "pet-a").busy).toBe(true);
  });

  it("does not spin on the others", () => {
    // A spinner on every row is a different lie from no spinner at all: it
    // says the register is issuing four codes.
    expect(assignControl("pet-a", "pet-b").busy).toBe(false);
  });

  it("refuses EVERY row, including the ones not spinning", () => {
    /*
      The whole point. Refusing only the pressed row still allows a second
      payload to be minted from the next row down, and the second `setStage`
      discards the first — same permanent loss, one row over.
    */
    expect(assignControl("pet-a", "pet-a").disabled).toBe(true);
    expect(assignControl("pet-a", "pet-b").disabled).toBe(true);
  });

  it("leaves every row pressable when nothing is in flight", () => {
    // A guard that refused unconditionally would satisfy everything above and
    // make the screen impossible to use.
    expect(assignControl(null, "pet-a")).toEqual({ busy: false, disabled: false });
  });
});

describe("the Stage union", () => {
  /**
   * Every declared stage is reachable.
   *
   * This is the class of bug rather than the instance. A member that nothing
   * constructs does not fail to compile, does not fail review — it reads as
   * handled — and every comparison against it silently answers false. Here
   * that turned a busy flag into a permanent `false` on the one control whose
   * second press costs a tag.
   */
  const declared = [
    ...STAGES.slice(
      STAGES.indexOf("export type Stage ="),
      STAGES.indexOf("export function assignControl"),
    ).matchAll(/kind: "(\w+)"/g),
  ].map((m) => m[1]);

  it("was actually found in the source", () => {
    // A regex that matches nothing passes every assertion below it.
    expect(declared).toContain("issuing");
    expect(declared.length).toBeGreaterThanOrEqual(5);
  });

  it.each(declared)("%s is a stage something puts the screen into", (kind) => {
    const constructed = new RegExp(`(?:setStage|useState<Stage>)\\(\\{\\s*kind: "${kind}"`).test(
      SCREEN,
    );

    expect(constructed, `nothing ever sets Stage to "${kind}"`).toBe(true);
  });
});

describe("refusing tags that already contain data", () => {
  it("explains why recognised and unrecognised tags are refused", () => {
    expect(occupiedTagReason({ result: "unknown" })).toContain("Use a blank tag");
    expect(occupiedTagReason({ result: "malformed", detail: "Not a valid tag" })).toContain(
      "Use a blank tag",
    );
    expect(
      occupiedTagReason({
        result: "unassigned",
        label: "CDO-000017",
        awaitingVerification: false,
      }),
    ).toContain("CDO-000017");
    expect(
      occupiedTagReason({
        result: "inactive",
        detail: "Replaced.",
      }),
    ).toContain("inactive");
  });

  it("detects when the Tag ID field needs to be saved before writing", () => {
    expect(idNeedsSave("CDO-000018", "CDO-000018")).toBe(false);
    expect(idNeedsSave("  CDO-000018  ", "CDO-000018")).toBe(false);
    expect(idNeedsSave("   ", "CDO-000018")).toBe(false);
    expect(idNeedsSave("CDO-000025", "CDO-000018")).toBe(true);
    expect(idNeedsSave("CDO-000001", null)).toBe(true);
  });
});

describe("a Tag ID that could not be saved", () => {
  it("says the typed ID was refused, nothing was written, and which ID the tag keeps", () => {
    const text = idRefusedNote(
      "Another tag already has that ID.",
      "CDO-000018",
      "CDO-000020",
      "Rewrite tag",
    );
    expect(text).toContain("CDO-000018 was not used: another tag already has that ID.");
    expect(text).toContain("Nothing was written to the tag.");
    expect(text).toContain("back to CDO-000020");
    expect(text).toContain('tap "Rewrite tag"');
  });

  it("asks for a different ID when the tag has no reserved ID to fall back to", () => {
    const text = idRefusedNote("That ID is not valid", " abc ", null, "Write to tag");
    expect(text).toContain("abc was not used: that ID is not valid.");
    expect(text).toContain("Type a different unused ID");
  });
});

describe("the write screen (audit item 8)", () => {
  it("starts without reserving a Tag ID on mount, and reserves only when Write to tag is pressed", () => {
    expect(SCREEN).toContain('useState<Stage>({ kind: "searching" })');
    expect(SCREEN).not.toMatch(/useEffect\(\(\) => \{\s*void (?:prepare|reserveTag)\(\);/);
    expect(SCREEN).toContain(
      "const issued = existingIssued ?? (await reserveTag(controller.signal));",
    );
    expect(SCREEN).not.toContain("Number as stock");
  });

  it("releases an unwritten reservation if the person cancels or leaves before writing", () => {
    expect(SCREEN).toMatch(/actOnTag\(\s*tag\.tagId,\s*"remove"/);
    expect(SCREEN).toContain("discardOfflineTag(tag.offlineId)");
    expect(SCREEN).toMatch(/if \(result\.kind === "written"\) \{\s*unwrittenRef\.current = null;/);
  });

  it("never releases while the chip write is awaiting its result", () => {
    expect(SCREEN).toContain("chipWriteInFlight.current) return;");
    expect(SCREEN).toMatch(
      /chipWriteInFlight\.current = true;[\s\S]*?await writeTagPayload[\s\S]*?finally \{\s*chipWriteInFlight\.current = false;/,
    );
  });

  it("puts the reserved ID back in the field when a typed ID is refused", () => {
    expect(SCREEN).toContain('setIdDraft(current.label ?? "")');
  });
});
