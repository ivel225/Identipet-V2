import { describe, expect, it } from "vitest";
import {
  canonicalName,
  DUPLICATE_NAME_THRESHOLD,
  rankByNameSimilarity,
  trigramSimilarity,
  trigrams,
} from "@identipet/domain";

/**
 * These assert agreement with PostgreSQL's pg_trgm, not merely that the
 * function is self-consistent. The duplicate warning moves into SQL when the
 * database is running, and it must flag the same households afterwards.
 */

describe("trigram extraction matches show_trgm", () => {
  it("pads with two leading and one trailing space", () => {
    // pg_trgm: show_trgm('cat') = {"  c"," ca","at ","cat"}
    expect([...trigrams("cat")].sort()).toEqual(["  c", " ca", "at ", "cat"]);
  });

  it("handles a four-letter word", () => {
    // pg_trgm: show_trgm('word') = {"  w"," wo","ord","rd ","wor"}
    expect([...trigrams("word")].sort()).toEqual(["  w", " wo", "ord", "rd ", "wor"]);
  });

  it("splits on non-alphanumerics, so a hyphenated surname is two words", () => {
    const hyphen = trigrams("reyes-cruz");
    const spaced = trigrams("reyes cruz");
    expect([...hyphen].sort()).toEqual([...spaced].sort());
  });

  it("is case-insensitive", () => {
    expect([...trigrams("Santos")].sort()).toEqual([...trigrams("SANTOS")].sort());
  });

  it("produces nothing for a string with no alphanumerics", () => {
    expect(trigrams("   ").size).toBe(0);
    expect(trigrams("???").size).toBe(0);
  });
});

describe("similarity is Jaccard over those sets", () => {
  it("scores a one-letter difference as pg_trgm does", () => {
    // 'reyes' -> {"  r"," re","rey","eye","yes","es "}   (6)
    // 'reyez' -> {"  r"," re","rey","eye","yez","ez "}   (6)
    // shared 4, union 6 + 6 - 4 = 8, so 0.5.
    expect(trigramSimilarity("reyes", "reyez")).toBeCloseTo(0.5, 10);
  });

  it("scores an identical string as 1", () => {
    expect(trigramSimilarity("Carmela Aquino", "carmela aquino")).toBe(1);
  });

  it("scores strings sharing nothing as 0", () => {
    expect(trigramSimilarity("Reyes", "Bautista")).toBe(0);
  });

  it("does not treat two empty strings as identical", () => {
    // Otherwise every blank name is a duplicate of every other blank name.
    expect(trigramSimilarity("", "")).toBe(0);
    expect(trigramSimilarity("   ", "-")).toBe(0);
  });

  it("is symmetric", () => {
    const pairs = [
      ["Maria Santos", "Mario Santos"],
      ["Juan Cruz", "Juana Cruz"],
      ["Delacruz", "Dela Cruz"],
    ];
    for (const [a, b] of pairs) {
      expect(trigramSimilarity(a!, b!)).toBeCloseTo(trigramSimilarity(b!, a!), 10);
    }
  });

  it("never leaves the unit interval", () => {
    const samples = ["Ana", "Ana Reyes", "Reyes", "x", "Maria Cristina Bautista-Lim", "  "];
    for (const a of samples) {
      for (const b of samples) {
        const score = trigramSimilarity(a, b);
        expect(score).toBeGreaterThanOrEqual(0);
        expect(score).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("canonical name", () => {
  it("drops the middle name and collapses whitespace", () => {
    // Middle names are recorded inconsistently, so including one makes
    // "Maria C. Santos" and "Maria Santos" look less alike than they are.
    expect(canonicalName("  Maria ", "  Santos  ")).toBe("Maria Santos");
  });
});

describe("ranking duplicate candidates", () => {
  const owners = [
    { id: "1", name: "Carmela Aquino" },
    { id: "2", name: "Carmela Aquiño" },
    { id: "3", name: "Carmelo Aquino" },
    { id: "4", name: "Jonas Delacruz" },
    { id: "5", name: "Ana Reyes" },
  ];
  const rank = (candidate: string) => rankByNameSimilarity(candidate, owners, (o) => o.name);

  it("puts an exact match first with a score of 1", () => {
    const [top] = rank("carmela   aquino");
    expect(top?.item.id).toBe("1");
    expect(top?.score).toBe(1);
    expect(top?.exact).toBe(true);
  });

  it("catches a one-letter typo the old exact match missed", () => {
    // "Carmelo" vs "Carmela" — the previous implementation compared first and
    // last name for equality and returned nothing here.
    expect(rank("Carmelo Aquino").map((m) => m.item.id)).toContain("3");
  });

  it("catches a transposition", () => {
    expect(rank("Carmela Aqunio").map((m) => m.item.id)).toContain("1");
  });

  it("does not flag an unrelated household", () => {
    expect(rank("Ana Reyes").map((m) => m.item.id)).not.toContain("4");
  });

  it("returns nothing for a name too short to judge", () => {
    expect(rank("A")).toEqual([]);
    expect(rank("")).toEqual([]);
  });

  it("orders by descending score", () => {
    const scores = rank("Carmela Aquino").map((m) => m.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it("respects a caller-supplied threshold", () => {
    const loose = rankByNameSimilarity("Carmelo Aquino", owners, (o) => o.name, 0.1);
    const strict = rankByNameSimilarity("Carmelo Aquino", owners, (o) => o.name, 0.99);

    expect(loose.length).toBeGreaterThan(strict.length);
    // An exact match survives any threshold — it is the strongest signal there
    // is, and no cutoff should be able to hide one.
    expect(
      rankByNameSimilarity("Ana Reyes", owners, (o) => o.name, 1).map((m) => m.item.id),
    ).toEqual(["5"]);
  });

  it("uses a default threshold that is stricter than pg_trgm's 0.3", () => {
    // pg_trgm's default flags unrelated short surnames sharing a few trigrams.
    expect(DUPLICATE_NAME_THRESHOLD).toBeGreaterThan(0.3);
  });
});
