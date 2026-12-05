import { describe, expect, it } from "vitest";
import { inflateSync } from "node:zlib";
import { detailPdfDownload, renderTablePdf, type PdfTableReport } from "@/lib/reports/pdf";

const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

function report(rows: number): PdfTableReport {
  return {
    heading: "Pet owners and pets by barangay",
    notes: ["Covers every barangay, all dates."],
    band: "PET OWNERS AND PETS BY BARANGAY",
    columns: [
      { label: "Barangay", align: "left", weight: 2 },
      { label: "No. of Dog", align: "right", weight: 1 },
    ],
    rows: Array.from({ length: rows }, (_, i) => [`Barangay ${i + 1}`, i]),
    total: ["TOTAL", 123],
  };
}

/** Every object the cross-reference table points at must start exactly there. */
function checkXref(pdf: string) {
  const start = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(pdf)![1]);
  expect(pdf.slice(start, start + 4)).toBe("xref");
  const entries = [...pdf.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  entries.forEach((offset, i) => expect(pdf.slice(offset).startsWith(`${i + 1} 0 obj`)).toBe(true));
  for (const match of pdf.matchAll(/<< \/Length (\d+)(?: \/Filter \/FlateDecode)? >>\nstream\n/g)) {
    const body = match.index! + match[0].length;
    expect(pdf.slice(body + Number(match[1]), body + Number(match[1]) + 10)).toBe("\nendstream");
  }
}

async function detailStreams(response: Response): Promise<string> {
  const pdf = Buffer.from(await response.arrayBuffer()).toString("latin1");
  checkXref(pdf);
  expect(pdf).toContain("/MediaBox [0 0 841.89 595.28]");
  return [...pdf.matchAll(/<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g)]
    .map((match) => {
      const start = match.index + match[0].length;
      return inflateSync(
        Buffer.from(pdf.slice(start, start + Number(match[1])), "latin1"),
      ).toString("latin1");
    })
    .join("\n");
}

describe("table PDF", () => {
  it("is a well-formed PDF with the table's text in it", () => {
    const pdf = latin1(renderTablePdf(report(3)));
    expect(pdf.startsWith("%PDF-1.4\n")).toBe(true);
    checkXref(pdf);
    expect(pdf).toContain("(PET OWNERS AND PETS BY BARANGAY) Tj");
    expect(pdf).toContain("(Barangay 3) Tj");
    expect(pdf).toContain("(TOTAL) Tj");
    expect(pdf).toContain("(Page 1 of 1) Tj");
    expect(pdf).toContain("/Count 1");
  });

  it("puts a header too long for its column on two lines instead of cutting it", () => {
    const pdf = latin1(
      renderTablePdf({
        ...report(1),
        columns: [
          { label: "Barangay", align: "left", weight: 2 },
          { label: "No. of Pet Owner Registered", align: "right", weight: 1.3 },
          { label: "No. of Dog", align: "right", weight: 1.3 },
          { label: "No. of Cat", align: "right", weight: 1.3 },
        ],
      }),
    );
    checkXref(pdf);
    expect(pdf).toContain("(No. of Pet Owner) Tj");
    expect(pdf).toContain("(Registered) Tj");
    expect(pdf).not.toContain("\x85) Tj");
  });

  it("runs onto more pages, repeating the header, when the table is long", () => {
    const pdf = latin1(renderTablePdf(report(80)));
    checkXref(pdf);
    expect(pdf).toContain("/Count 3");
    expect(pdf).toContain("(PET OWNERS AND PETS BY BARANGAY \\(continued\\)) Tj");
    expect(pdf).toContain("(Barangay 80) Tj");
    expect(pdf).toContain("(Page 3 of 3) Tj");
  });

  it("writes accented letters in WinAnsi and never breaks on other characters", () => {
    const pdf = latin1(renderTablePdf({ ...report(0), rows: [["Pigsag-an (Niño) \\ 漢", 1]] }));
    checkXref(pdf);
    expect(pdf).toContain("(Pigsag-an \\(Ni\xf1o\\) \\\\ ?) Tj");
  });
});

describe("detailed download", () => {
  it("wraps long cells, repeats headers and preserves the last column and row", async () => {
    const headers = Array.from({ length: 12 }, (_, i) => `test_column_${i + 1}`);
    const rows = Array.from({ length: 60 }, (_, i) => headers.map((_, j) => `${i + 1}-${j + 1}`));
    const longValue = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".repeat(5);
    rows[0]![0] = longValue;
    const response = detailPdfDownload("test.pdf", "Detail", ["Test scope"], headers, rows);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    const streams = await detailStreams(response);
    expect(streams).toContain("(Column group 1 of 2) Tj");
    expect(streams).toContain("(Column group 2 of 2) Tj");
    expect(streams).toContain("(Column group 2 of 2 \\(continued\\)) Tj");
    expect(streams.match(/\(Test column 12\) Tj/g)!.length).toBeGreaterThan(1);
    expect(streams).toContain("(60-12) Tj");
    expect(streams).not.toContain("\x85) Tj");
    expect([...streams.matchAll(/\(([A-Z]+)\) Tj/g)].map((match) => match[1]).join("")).toBe(
      longValue,
    );
  });

  it("provides a printable empty report and refuses oversized requests before rendering", async () => {
    const blank = detailPdfDownload("test.pdf", "Detail", [], ["name"], []);
    expect(await detailStreams(blank)).toContain("(No matching records.) Tj");
    const oversized = detailPdfDownload(
      "test.pdf",
      "Detail",
      [],
      ["name"],
      Array.from({ length: 20_001 }, () => []),
    );
    expect(oversized.status).toBe(422);
    expect(await oversized.json()).toMatchObject({ error: "too_large" });
  });
});
