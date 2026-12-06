import { describe, expect, it } from "vitest";
import { CDO_BARANGAYS } from "@identipet/domain";
import { NO_FILTERS } from "@/lib/reports/filters";
import { PSGC_CDO_BARANGAY_NAMES, reportBarangayName } from "@/lib/reports/barangay-name";
import { barangaySummary } from "@/lib/reports/summary";

describe("barangay names in the report files", () => {
  it("lists the city's 80 barangays once each", () => {
    expect(PSGC_CDO_BARANGAY_NAMES).toHaveLength(80);
    expect(new Set(PSGC_CDO_BARANGAY_NAMES).size).toBe(80);
  });

  it("gives every barangay in the register its own PSGC name", () => {
    const printed = CDO_BARANGAYS.map((b) => reportBarangayName(b.name));
    expect(new Set(printed)).toEqual(new Set(PSGC_CDO_BARANGAY_NAMES));
  });

  it("drops the prefix from named barangays and keeps it on numbered ones", () => {
    expect(reportBarangayName("Barangay Agusan")).toBe("Agusan");
    expect(reportBarangayName("Barangay F. S. Catanico")).toBe("F. S. Catanico");
    expect(reportBarangayName("Barangay Camaman-an")).toBe("Camaman-an");
    expect(reportBarangayName("Barangay 7")).toBe("Barangay 7");
    expect(reportBarangayName("Barangay 40")).toBe("Barangay 40");
  });

  it("leaves a name it does not know as stored", () => {
    expect(reportBarangayName("Barangay Old")).toBe("Barangay Old");
    expect(reportBarangayName("")).toBe("");
  });

  it("prints the PSGC name in the barangay summary, in the register's order", () => {
    const table = barangaySummary(
      [
        { id: "b-carmen", name: "Barangay Carmen" },
        { id: "b-1", name: "Barangay 1" },
      ],
      [
        {
          id: "o1",
          barangayId: "b-carmen",
          barangayName: "Barangay Carmen",
          createdAt: "2026-03-10T02:00:00Z",
          archivedAt: null,
        },
      ],
      [],
      NO_FILTERS,
    );
    expect(table.rows).toEqual([
      ["Barangay 1", 0, 0, 0],
      ["Carmen", 1, 0, 0],
    ]);
  });
});
