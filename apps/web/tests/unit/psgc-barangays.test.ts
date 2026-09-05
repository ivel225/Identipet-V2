import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BARANGAYS } from "@/lib/data/fixtures";

/**
 * The register's barangay list, against the official one.
 *
 * HANDOFF has carried "check the barangay names against the PSA/PSGC register
 * before the pilot" as an open item since the list grew from four to eighty.
 * This is that check, and it is a test rather than a one-off because the
 * failure it prevents is silent: a barangay spelled the way somebody in the
 * office says it, rather than the way the national register writes it, still
 * looks completely correct on screen. It only surfaces later, when a return has
 * to be filed, an export has to be joined to PSA population figures, or a
 * vaccination round has to be reconciled against a barangay that — officially —
 * does not exist under that name.
 *
 * It caught two on its first run. "Canitoan" is officially **Canito-an**, and
 * the hyphen is not decorative: Camaman-an and Pigsag-an keep theirs, so
 * dropping this one was a transcription slip rather than a local convention.
 * "F.S. Catanico" is officially **F. S. Catanico**, with the space. Both would
 * have failed an exact-name join and neither would ever have looked wrong.
 *
 * ## The source, and why it is checked in
 *
 * `supabase/reference/psgc-cdo-barangays.json`, from the NAMRIA/PSA Common
 * Operational Dataset. Committed rather than fetched, because a test that
 * reaches the network fails when the network does and tells you nothing about
 * your code — and because the point is to notice when THIS repository drifts,
 * which needs a fixed thing to drift from. Refreshing it is a deliberate act
 * with a diff to read.
 *
 * ## The one normalisation, stated once
 *
 * The source writes the forty numbered poblacion barangays as "Barangay 1
 * (Pob.)" and every other barangay as a bare name. The register writes
 * "Barangay 1" and "Barangay Agusan". So: drop " (Pob.)", ensure the "Barangay "
 * prefix. That is the whole of the allowed difference, and anything else is a
 * discrepancy this test is here to report.
 */

interface PsgcBarangay {
  psgc: string;
  name: string;
}

const reference = JSON.parse(
  readFileSync(
    join(process.cwd(), "..", "..", "supabase", "reference", "psgc-cdo-barangays.json"),
    "utf8",
  ),
) as { barangays: PsgcBarangay[] };

/** The official name, written the way this register writes it. */
function asRegistered(officialName: string): string {
  const bare = officialName.replace(/\s*\(Pob\.\)$/, "").trim();
  return bare.startsWith("Barangay ") ? bare : `Barangay ${bare}`;
}

describe("the official list", () => {
  it("is the eighty barangays of Cagayan de Oro", () => {
    // A guard on the reference file itself. If a refresh ever brings back a
    // different city or a truncated download, every assertion below would go
    // quiet rather than wrong.
    expect(reference.barangays).toHaveLength(80);
    expect(new Set(reference.barangays.map((b) => b.psgc)).size).toBe(80);
    for (const b of reference.barangays) expect(b.psgc).toMatch(/^PH104305\d{3}$/);
  });
});

describe("the register's barangay names", () => {
  it("match the PSGC register exactly, once the one normalisation is applied", () => {
    const official = new Set(reference.barangays.map((b) => asRegistered(b.name)));
    const ours = new Set(BARANGAYS.map((b) => b.name));

    // Reported as two directed differences rather than one set comparison: a
    // failure should say which barangay is misspelled, not that two eighty-item
    // lists are unequal.
    expect([...ours].filter((n) => !official.has(n)).sort()).toEqual([]);
    expect([...official].filter((n) => !ours.has(n)).sort()).toEqual([]);
  });

  it("keeps the hyphens the official spelling uses", () => {
    /*
      Called out on its own because this is the shape of the error that got
      through. Three CdO barangays carry a hyphen and one of them had lost it;
      a set comparison reports that as two unrelated strings, which reads as a
      missing barangay rather than as a typo.
    */
    const names = BARANGAYS.map((b) => b.name);
    expect(names).toContain("Barangay Camaman-an");
    expect(names).toContain("Barangay Canito-an");
    expect(names).toContain("Barangay Pigsag-an");
  });
});
