import { describe, expect, it } from "vitest";
import { resolveScanOutcome } from "@identipet/domain";
import type { TagStatus } from "@identipet/domain";

/**
 * What a scanned tag resolves to.
 *
 * Four branches, and three of them are privacy decisions rather than lookups.
 * The rule is shared because `public.resolve_scan` must reach the same answers
 * and the two are never exercised by the same test — this is the half that
 * can be.
 */

const PET = "d0000000-0000-4000-8000-000000000001";

describe("a tag nobody issued", () => {
  it("is unknown and names nothing", () => {
    expect(resolveScanOutcome({ tag: null, petIsLive: false })).toEqual({
      result: "unknown",
      petId: null,
    });
  });

  /*
    `petIsLive` is irrelevant with no tag, and must stay irrelevant. A version
    that read it first would answer differently depending on a fact about an
    animal the tag does not identify.
  */
  it("is unknown whatever is said about the pet", () => {
    expect(resolveScanOutcome({ tag: null, petIsLive: true }).result).toBe("unknown");
  });
});

describe("a tag that is not active", () => {
  /*
    The animal IS named here. Staff holding a retired collar need to know which
    record it belonged to, and the tag was legitimately issued for it.
  */
  it.each<TagStatus>(["issued", "replaced", "revoked"])(
    "%s is inactive and names the pet",
    (status) => {
      expect(resolveScanOutcome({ tag: { status, petId: PET }, petIsLive: true })).toEqual({
        result: "inactive",
        petId: PET,
      });
    },
  );

  it("is inactive even when the pet is gone", () => {
    expect(
      resolveScanOutcome({ tag: { status: "revoked", petId: PET }, petIsLive: false }),
    ).toEqual({ result: "inactive", petId: PET });
  });
});

describe("an active tag", () => {
  it("on a live animal is known and names it", () => {
    expect(resolveScanOutcome({ tag: { status: "active", petId: PET }, petIsLive: true })).toEqual({
      result: "known",
      petId: PET,
    });
  });

  /*
    The branch that matters most, and the one easiest to write as `inactive`
    because the tag is technically still live.

    `inactive` NAMES a pet. Naming an archived one tells whoever is holding the
    collar that a withdrawn record still exists, which is exactly what
    archiving is supposed to stop. So it reads as unknown, and carries no id.
  */
  it("on an archived animal is unknown and names nothing", () => {
    const outcome = resolveScanOutcome({ tag: { status: "active", petId: PET }, petIsLive: false });

    expect(outcome.result).toBe("unknown");
    expect(outcome.petId).toBeNull();
    // Said twice on purpose: leaking the id would defeat the branch entirely.
    expect(JSON.stringify(outcome)).not.toContain(PET);
  });
});

describe("a stock tag, linked to no animal", () => {
  /*
    Stock is numbered at a desk before anybody decides which animal it is for.
    In service it reads `unassigned`; retired it reads `inactive`. Neither can
    name a pet, because there is none — and naming nothing is also what keeps
    it out of the exact-location entitlement, which is keyed on `known`.
  */
  it.each<TagStatus>(["issued", "active"])("%s stock is unassigned and names nothing", (status) => {
    expect(resolveScanOutcome({ tag: { status, petId: null }, petIsLive: false })).toEqual({
      result: "unassigned",
      petId: null,
    });
  });

  it.each<TagStatus>(["replaced", "revoked"])(
    "retired %s stock is inactive and names nothing",
    (status) => {
      expect(resolveScanOutcome({ tag: { status, petId: null }, petIsLive: false })).toEqual({
        result: "inactive",
        petId: null,
      });
    },
  );

  it("is never known, whatever is said about a pet", () => {
    for (const status of ["issued", "active", "replaced", "revoked"] as TagStatus[]) {
      expect(resolveScanOutcome({ tag: { status, petId: null }, petIsLive: true }).result).not.toBe(
        "known",
      );
    }
  });
});

describe("the rule as a whole", () => {
  /*
    Every combination, so a future branch cannot be added that quietly changes
    an existing answer.
  */
  const statuses: (TagStatus | null)[] = [null, "issued", "active", "replaced", "revoked"];

  it.each(
    statuses.flatMap((status) =>
      [true, false].map((live) => [String(status), live] as [string, boolean]),
    ),
  )("tag %s with a live pet = %s never names an archived animal", (status, live) => {
    const outcome = resolveScanOutcome({
      tag: status === "null" ? null : { status: status as TagStatus, petId: PET },
      petIsLive: live,
    });

    /*
      The invariant across the whole table: an id comes back only when the tag
      exists, and never for an ACTIVE tag whose animal is archived.
    */
    if (outcome.petId !== null) {
      expect(status).not.toBe("null");
      if (status === "active") expect(live).toBe(true);
    }
  });

  it("only ever answers known, inactive or unknown", () => {
    for (const status of statuses) {
      for (const live of [true, false]) {
        const outcome = resolveScanOutcome({
          tag: status === null ? null : { status, petId: PET },
          petIsLive: live,
        });
        expect(["known", "inactive", "unknown"]).toContain(outcome.result);
      }
    }
  });
});
