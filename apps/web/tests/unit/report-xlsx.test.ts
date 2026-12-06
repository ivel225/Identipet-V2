import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { NO_FILTERS } from "@/lib/reports/filters";
import { barangaySummary, NO_BARANGAY, speciesSummary } from "@/lib/reports/summary";
import { registerAbout, summaryWorkbook } from "@/lib/reports/workbooks";
import { crc32, friendlyHeader, renderXlsx, type XlsxSheet } from "@/lib/reports/xlsx";

/** The parts of the deflated ZIP, each checked against its size and CRC. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const parts = new Map<string, string>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    expect(view.getUint16(at + 8, true)).toBe(8); // deflate
    const crc = view.getUint32(at + 14, true);
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = decoder.decode(bytes.subarray(at + 30, at + 30 + nameLength));
    const data = new Uint8Array(
      inflateRawSync(bytes.subarray(at + 30 + nameLength, at + 30 + nameLength + size)),
    );
    expect(data.length, name).toBe(view.getUint32(at + 22, true));
    expect(crc32(data), name).toBe(crc);
    parts.set(name, decoder.decode(data));
    at += 30 + nameLength + size;
  }
  // The central directory follows, then the end record naming every part.
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  expect(view.getUint16(end + 10, true)).toBe(parts.size);
  return parts;
}

const sheet = (extra: Partial<XlsxSheet> = {}): XlsxSheet => ({
  sheetName: "Pets",
  title: "Pet register",
  notes: ["IdentiPet · City Veterinary Office", "Generated 4 December 2026"],
  headers: ["pet_id", "name", "registration_status", "registered_on", "age_ms"],
  rows: [
    ["p1", "Bantay", "pending", "2026-01-01", 1200],
    ["p2", '=HYPERLINK("x")', "nothing_to_sync", "2026-01-01 08:30:00", 3.5],
  ],
  columnTypes: { registration_status: "code", registered_on: "date" },
  ...extra,
});

describe("column headings", () => {
  it("reads as words, with units and acronyms", () => {
    expect(friendlyHeader("owner_id")).toBe("Owner ID");
    expect(friendlyHeader("lookup_retrieval_ms")).toBe("Lookup retrieval (ms)");
    expect(friendlyHeader("has_nfc_tag")).toBe("Has NFC tag");
    expect(friendlyHeader("No. of Dog")).toBe("No. of Dog");
  });
});

describe("the workbook", () => {
  it("is a valid ZIP of the parts Excel needs, with a table and an About sheet", () => {
    const parts = unzip(renderXlsx(sheet({ about: [{ label: "Report", text: "Pets" }] })));
    expect([...parts.keys()]).toEqual(
      expect.arrayContaining([
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/workbook.xml",
        "xl/styles.xml",
        "xl/worksheets/sheet1.xml",
        "xl/worksheets/sheet2.xml",
        "xl/tables/table1.xml",
      ]),
    );
    expect(parts.get("[Content_Types].xml")).toContain("/xl/worksheets/sheet2.xml");
    expect(parts.get("xl/workbook.xml")).toContain('<sheet name="About" sheetId="2" r:id="rId3"/>');
    expect(parts.get("xl/_rels/workbook.xml.rels")).toContain('Id="rId3"');
  });

  it("names the table's columns exactly as its header cells read", () => {
    const parts = unzip(renderXlsx(sheet()));
    const table = parts.get("xl/tables/table1.xml")!;
    const names = [...table.matchAll(/<tableColumn id="\d+" name="([^"]*)"/g)].map((m) => m[1]);
    expect(names).toEqual(["Pet ID", "Name", "Registration status", "Registered on", "Age (ms)"]);
    const sheetXml = parts.get("xl/worksheets/sheet1.xml")!;
    for (const name of names) expect(sheetXml).toContain(`<t xml:space="preserve">${name}</t>`);
    // Header row through the last data row; nothing else.
    const ref = /<table [^>]* ref="A(\d+):E(\d+)"/.exec(table)!;
    expect(Number(ref[2]) - Number(ref[1])).toBe(2);
  });

  it("writes numbers, dates and statuses as an analyst would, and formulas as text", () => {
    const sheetXml = unzip(renderXlsx(sheet())).get("xl/worksheets/sheet1.xml")!;
    // 1 January 2026 is day 46023 in Excel; 08:30 is 0.3541666… of a day.
    expect(sheetXml).toMatch(/<c r="D\d+" s="11"><v>46023<\/v><\/c>/);
    expect(sheetXml).toMatch(/<c r="D\d+" s="12"><v>46023\.354166/);
    expect(sheetXml).toMatch(/<c r="E\d+" s="5"><v>1200<\/v><\/c>/);
    expect(sheetXml).toContain("Pending");
    expect(sheetXml).toContain("Nothing to sync");
    expect(sheetXml).toContain("=HYPERLINK(&quot;x&quot;)");
    expect(sheetXml).not.toContain("<f>");
  });

  it("writes free text exactly as given, whatever it looks like", () => {
    const sheetXml = unzip(
      renderXlsx(
        sheet({
          rows: [
            ["p3", "2026-12-04", "no", "yes", 1],
            ["p4", "no", "verified", "2026-12-04", 2],
          ],
          columnTypes: { registered_on: "date" },
        }),
      ),
    ).get("xl/worksheets/sheet1.xml")!;
    // A pet named "2026-12-04" or "no" keeps its name; an undeclared column
    // is not turned into words; a declared date column still holds a date.
    expect(sheetXml).toMatch(
      /<c r="B\d+" s="4" t="inlineStr"><is><t xml:space="preserve">2026-12-04<\/t>/,
    );
    expect(sheetXml).toContain('<t xml:space="preserve">no</t>');
    expect(sheetXml).toContain('<t xml:space="preserve">verified</t>');
    expect(sheetXml).toContain('<t xml:space="preserve">yes</t>');
    expect(sheetXml).toMatch(/<c r="D\d+" s="11"><v>46360<\/v>/);
  });

  it("protects text Excel would otherwise decode", () => {
    const sheetXml = unzip(
      renderXlsx(sheet({ rows: [["p5", "Tag _x0041_ two\r\nlines", "", "", 0]] })),
    ).get("xl/worksheets/sheet1.xml")!;
    expect(sheetXml).toContain("Tag _x005F_x0041_ two_x000D_\nlines");
  });

  it("reads back exactly as written, even when escape-like runs overlap", () => {
    // Excel's reading: every _xHHHH_ is one character, decoded in one pass.
    const excelReads = (text: string) =>
      text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
    for (const name of [
      "tag_x0041_x0042_",
      "_x0041__x0042_",
      "a_x005F_b",
      "plain_name_x",
      "two\r\nlines",
    ]) {
      const sheetXml = unzip(renderXlsx(sheet({ rows: [["p6", name, "", "", 0]] }))).get(
        "xl/worksheets/sheet1.xml",
      )!;
      const written =
        /<c r="B\d+" s="4" t="inlineStr"><is><t xml:space="preserve">([^<]*)<\/t>/.exec(
          sheetXml,
        )![1]!;
      expect(excelReads(written), name).toBe(name);
    }
  });

  it("keeps an empty report a valid table", () => {
    const sheetXml = unzip(renderXlsx(sheet({ rows: [] }))).get("xl/worksheets/sheet1.xml")!;
    expect(sheetXml).toContain("No records match this report.");
  });

  it("gives equal bytes for equal content", () => {
    expect(renderXlsx(sheet())).toEqual(renderXlsx(sheet()));
  });
});

const B1 = "b1000000-0000-4000-8000-000000000001";
const B2 = "b1000000-0000-4000-8000-000000000002";
const barangays = [
  { id: B1, name: "Barangay 1" },
  { id: B2, name: "Barangay 2" },
];
const owner = (id: string, barangayId: string) => ({
  id,
  barangayId,
  barangayName: null,
  createdAt: "2026-03-10T02:00:00Z",
  archivedAt: null,
});
const pet = (ownerId: string, species: "dog" | "cat", sex: "female" | "male") => ({
  ownerId,
  species,
  sex,
  createdAt: "2026-03-10T02:00:00Z",
  archivedAt: null,
});
const owners = [owner("o1", B1), owner("o2", B2)];
const pets = [
  pet("o1", "dog", "female"),
  pet("o1", "dog", "male"),
  pet("o1", "cat", "female"),
  pet("o2", "cat", "male"),
];

describe("the summary workbooks", () => {
  it("does not count the no-barangay row as a barangay", () => {
    const table = {
      headers: ["Barangay", "No. of Pet Owner Registered", "No. of Dog", "No. of Cat"],
      rows: [
        ["Barangay 1", 0, 0, 0],
        [NO_BARANGAY, 1, 1, 0],
      ],
      total: ["TOTAL", 1, 1, 0],
    };
    const book = summaryWorkbook("barangay-summary", table, "By barangay", [], "All", "Now");
    expect(book.highlights?.at(-1)).toEqual({
      label: "Barangays with registrations",
      value: "0 of 1",
    });
    // Its records still count in the totals.
    expect(book.total).toEqual(["TOTAL", 1, 1, 0, 1]);
    expect(book.rows.at(-1)?.at(-1)).toBe(1);
  });

  it("adds each barangay's pets, with no percentage column", () => {
    const table = barangaySummary(barangays, owners, pets, NO_FILTERS);
    const book = summaryWorkbook("barangay-summary", table, "By barangay", [], "All", "Now");
    expect(book.headers.slice(-2)).toEqual(["No. of Cat", "Total Pets"]);
    expect(book.rows).toEqual([
      ["Barangay 1", 1, 2, 1, 3],
      ["Barangay 2", 1, 0, 1, 1],
    ]);
    expect(book.total).toEqual(["TOTAL", 2, 2, 2, 4]);
    expect(book.percentColumns ?? []).toEqual([]);
    expect(book.highlights?.at(-1)).toEqual({
      label: "Barangays with registrations",
      value: "2 of 2",
    });
  });

  it("keeps the species table as the PDF has it, with no percentage column", () => {
    const table = speciesSummary(owners, pets, NO_FILTERS);
    const book = summaryWorkbook("species-summary", table, "Species", [], "All", "Now");
    expect(book.headers).toEqual(table.headers);
    expect(book.headers.at(-1)).toBe("SUB TOTAL");
    expect(book.rows).toEqual(table.rows);
    expect(book.percentColumns ?? []).toEqual([]);
    expect(book.highlights?.map((h) => h.value)).toEqual([4, 2, 2, 2, 2]);
  });

  it("shows zero pets, not a division by zero, when nothing matches", () => {
    const table = barangaySummary(barangays, [], [], NO_FILTERS);
    const book = summaryWorkbook("barangay-summary", table, "By barangay", [], "All", "Now");
    expect(book.rows.map((row) => row.at(-1))).toEqual([0, 0]);
    expect(book.total?.at(-1)).toBe(0);
  });

  it("explains every register column it knows", () => {
    const about = registerAbout(
      "owners",
      "Owner register",
      "Every barangay",
      "Now",
      ["owner_id", "full_name", "not_documented"],
      friendlyHeader,
    );
    const labels = about.map((item) => item.label);
    expect(labels).toContain("Personal data");
    expect(labels).toContain("Full name");
    expect(labels).not.toContain("Owner ID");
    expect(labels).not.toContain("Not documented");
  });
});

describe("printing", () => {
  it("fits a narrow sheet to the page width, and prints a wide one at full size", () => {
    const narrow = unzip(renderXlsx(sheet())).get("xl/worksheets/sheet1.xml")!;
    expect(narrow).toContain('fitToPage="1"');
    expect(narrow).toContain('fitToWidth="1"');

    const headers = Array.from({ length: 30 }, (_, i) => `step_${i + 1}_ms`);
    const wide = unzip(renderXlsx(sheet({ headers, rows: [headers.map((_, i) => i)] }))).get(
      "xl/worksheets/sheet1.xml",
    )!;
    expect(wide).toContain('fitToPage="0"');
    expect(wide).not.toContain("fitToWidth");
    expect(wide).toContain('orientation="landscape"');
  });
});
