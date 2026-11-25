import { describe, expect, it } from "vitest";
import { csvField, streamCsv, toCsv } from "@/lib/reports/csv";

describe("csvField — RFC 4180 quoting", () => {
  it("leaves a plain value alone", () => {
    expect(csvField("Bantay")).toBe("Bantay");
  });

  it("quotes a value containing a comma", () => {
    // Distinguishing marks are free text and routinely contain commas.
    expect(csvField("Brown and white, notched ear")).toBe('"Brown and white, notched ear"');
  });

  it("quotes and doubles embedded quotes", () => {
    expect(csvField('called "Bantoy"')).toBe('"called ""Bantoy"""');
  });

  it("quotes a value containing a newline", () => {
    expect(csvField("line one\nline two")).toBe('"line one\nline two"');
  });

  it("renders null and undefined as empty, not the string 'null'", () => {
    expect(csvField(null)).toBe("");
    expect(csvField(undefined)).toBe("");
  });

  it("renders numbers without quoting", () => {
    expect(csvField(120.9842)).toBe("120.9842");
    expect(csvField(0)).toBe("0");
  });
});

describe("csvField — spreadsheet formula injection", () => {
  it.each([
    ["=", "=1+1"],
    ["+", "+1"],
    ["-", "-large scar above right eye"],
    ["@", "@handle"],
  ])("neutralises a value starting with %s", (_label, value) => {
    const out = csvField(value);
    // A leading tab stops Excel and Sheets evaluating the cell, and reads the
    // same to a human. "-large scar" is not a contrived input — it is exactly
    // how someone records a distinguishing mark.
    expect(out.startsWith("\t") || out.startsWith('"\t')).toBe(true);
  });

  it("still escapes a formula that also needs quoting", () => {
    const out = csvField("=SUM(A1,A2)");
    expect(out).toContain("\t");
    expect(out.startsWith('"')).toBe(true);
  });

  it("does not touch a value that merely contains those characters later", () => {
    expect(csvField("Aspin - brown")).toBe("Aspin - brown");
  });
});

describe("toCsv", () => {
  it("streams the same bytes across batches", async () => {
    const rows = Array.from({ length: 501 }, (_, i) => [
      i,
      i % 2 === 0 ? "Caf\u00e9" : 'one, "two"',
    ]);
    const response = new Response(streamCsv(["number", "name"], rows));
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual(
      Array.from(new TextEncoder().encode(toCsv(["number", "name"], rows))),
    );
  });
  it("emits a header row and CRLF line endings", () => {
    const csv = toCsv(["a", "b"], [[1, 2]]);
    expect(csv).toContain("a,b\r\n");
    expect(csv).toContain("1,2\r\n");
  });

  it("starts with a byte-order mark so Excel reads UTF-8", () => {
    // Without it, accented names arrive mangled on Windows.
    expect(toCsv(["name"], [["José"]]).charCodeAt(0)).toBe(0xfeff);
  });

  it("handles an empty result set without producing a malformed file", () => {
    const csv = toCsv(["a", "b"], []);
    expect(csv).toContain("a,b");
    expect(csv.trim().split("\r\n")).toHaveLength(1);
  });
});
