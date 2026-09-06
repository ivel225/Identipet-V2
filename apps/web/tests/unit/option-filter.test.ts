import { describe, expect, it } from "vitest";
import { optionMatches, searchKey } from "@identipet/domain";
import { BARANGAYS } from "@/lib/data/fixtures";

/**
 * Narrowing a long dropdown by what somebody typed.
 *
 * The case that motivates all of this: a `<select>` already jumps as you type,
 * but it matches from the START of the label. Every barangay here is named
 * "Barangay Carmen", "Barangay Camaman-an", "Barangay Lapasan" — all eighty
 * share the first nine characters — so the browser's own type-ahead cannot find
 * any of them by the part a person actually knows. The feature exists and the
 * data defeats it.
 */

describe("what the browser's own type-ahead cannot do", () => {
  it("finds a barangay by the part of the name anybody would type", () => {
    // The whole point, stated as the thing that was impossible before.
    const matches = BARANGAYS.filter((b) => optionMatches(b.name, "carmen"));

    expect(matches.map((b) => b.name)).toEqual(["Barangay Carmen"]);
  });

  it("would have been useless as a prefix match", () => {
    // Not an assertion about our code — an assertion about why our code is
    // there. Every option shares this prefix, so prefix matching narrows
    // nothing.
    expect(BARANGAYS.every((b) => b.name.startsWith("Barangay "))).toBe(true);
    expect(BARANGAYS.filter((b) => b.name.toLowerCase().startsWith("carmen"))).toHaveLength(0);
  });
});

describe("diacritics", () => {
  /*
    Peña, Muñoz, Nuñez, Ibañez and Niño are ordinary surnames in Cagayan de
    Oro, and a clerk is typing on whatever keyboard the office has. If "pena"
    does not find "Peña" the search works for every household except the ones
    with a tilde — which nobody reports as a bug, they just stop trusting it.

    This project has already been caught by this exact character: the
    TypeScript mirror of the trigram index split words on `[^a-z0-9]` and
    disagreed with PostgreSQL on 97 of 2,485 name pairs, every one an ñ.
  */
  it.each([
    ["Peña", "pena"],
    ["Muñoz", "munoz"],
    ["Nuñez", "nunez"],
    ["Niño", "nino"],
  ])("folds %s so typing %s finds it", (name, typed) => {
    expect(optionMatches(name, typed)).toBe(true);
  });

  it("matches the other way round too", () => {
    // Somebody who does type the tilde must not be worse off than somebody
    // who does not.
    expect(optionMatches("Pena", "peña")).toBe(true);
  });
});

describe("punctuation and spacing", () => {
  it("finds a hyphenated barangay typed without the hyphen", () => {
    // "Camaman-an" is how the national register spells it; "camamanan" is how
    // somebody types it in a hurry. A hyphen a clerk did not know about must
    // not hide a barangay.
    expect(optionMatches("Barangay Camaman-an", "camamanan")).toBe(true);
    expect(optionMatches("Barangay Canito-an", "canitoan")).toBe(true);
  });

  it("finds initials typed without their full stops", () => {
    expect(optionMatches("Barangay F. S. Catanico", "fscatanico")).toBe(true);
    expect(optionMatches("Barangay F. S. Catanico", "catanico")).toBe(true);
  });

  it("matches across a space, which is a convenience and not a hazard", () => {
    // It only ever narrows a list somebody is looking at; nothing is decided
    // by it.
    expect(optionMatches("Ana Reyes", "anareyes")).toBe(true);
  });
});

describe("an empty query", () => {
  it("matches everything, so clearing the box restores the list", () => {
    // The alternative — an empty query matching nothing — empties the select
    // the moment somebody deletes what they typed.
    for (const query of ["", "   ", "...", "-"]) {
      expect(optionMatches("Barangay Carmen", query)).toBe(true);
    }
  });
});

describe("a query that matches nothing", () => {
  it("says so rather than matching loosely", () => {
    // This is a filter, not a similarity score. A near-miss is a miss, and
    // the duplicate-detection rule is the thing that does fuzzy matching.
    expect(optionMatches("Barangay Carmen", "carmenn")).toBe(false);
    expect(optionMatches("Barangay Carmen", "zzz")).toBe(false);
  });
});

describe("searchKey", () => {
  it("is exposed so a folding change reads as a folding change", () => {
    // Asserted directly, because a test that can only see yes/no answers
    // makes every folding adjustment look like a matching bug.
    expect(searchKey("Barangay F. S. Catanico")).toBe("barangayfscatanico");
    expect(searchKey("Peña-Muñoz")).toBe("penamunoz");
    expect(searchKey("   ")).toBe("");
  });
});
