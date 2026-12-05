/**
 * Printable report tables using the standard PDF fonts.
 *
 * The reports are a heading, a coloured title band, a header row, rows of
 * numbers and a bold total — nothing a PDF library is needed for. The two
 * standard fonts every PDF reader carries (Helvetica and Helvetica-Bold) are
 * used, so no font file is embedded and the file stays a few kilobytes.
 *
 * Text is written in WinAnsiEncoding, which covers the accented letters a
 * barangay or a name can carry (ñ, é). A character outside it prints as "?"
 * rather than breaking the file.
 */

import { deflateSync } from "node:zlib";
import { friendlyHeader } from "./xlsx";

export interface PdfColumn {
  label: string;
  align: "left" | "right";
  /** Share of the table's width; the shares need not add up to anything. */
  weight: number;
}

export interface PdfTableReport {
  /** The document's title, shown in the reader's window and at the top. */
  heading: string;
  /** Small lines under the heading: what the table covers, when it was made. */
  notes: string[];
  /** The text in the coloured band above the header row, e.g. "SUMMARY". */
  band: string;
  columns: PdfColumn[];
  rows: (string | number)[][];
  total?: (string | number)[];
}

// A4 portrait, in points.
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 40;
const BOTTOM = 56;
const BAND_H = 26;
const HEAD_H = 26;
const HEAD_H_TWO_LINES = 36;
const HEAD_SIZE = 9.5;
const ROW_H = 21;
const TOTAL_H = 28;
const PAD = 6;
const MAX_DETAIL_ROWS = 20_000;
const MAX_DETAIL_BYTES = 4_000_000;
const DETAIL_WIDTHS: Record<string, number> = {
  name: 112,
  full_name: 120,
  pet_name: 120,
  owner_name: 120,
  barangay: 100,
  species: 53,
  breed: 95,
  // Fits "Not recorded" on one line at the 9 pt row size.
  sex: 66,
  age: 61,
  has_active_tag: 67,
  registered_on: 86,
  longitude: 90,
  latitude: 90,
  attempt_id: 193,
  entry_id: 193,
  staff_name: 134,
  test_label: 134,
};

type Rgb = readonly [number, number, number];
const TEAL: Rgb = [17 / 255, 75 / 255, 82 / 255];
const WHITE: Rgb = [1, 1, 1];
const INK: Rgb = [0.07, 0.09, 0.11];
const MUTED: Rgb = [0.38, 0.42, 0.47];
const GRID: Rgb = [0.85, 0.87, 0.9];

/* Glyph widths (per 1000 em) of the standard fonts, from Adobe's metrics. */
// prettier-ignore
const HELVETICA = [
  278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,
  556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,
  667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,
  556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,
];
// prettier-ignore
const HELVETICA_BOLD = [
  278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,
  556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,
  667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,
  611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,
];

/** Unicode punctuation WinAnsiEncoding places in 0x80–0x9F. */
const WIN_ANSI_EXTRA: Record<string, number> = {
  "€": 0x80,
  "‚": 0x82,
  "„": 0x84,
  "…": 0x85,
  "‘": 0x91,
  "’": 0x92,
  "“": 0x93,
  "”": 0x94,
  "•": 0x95,
  "–": 0x96,
  "—": 0x97,
};

/** The text as single WinAnsi bytes, one character per byte. */
function toWinAnsi(text: string): string {
  let out = "";
  for (const char of text.normalize("NFC")) {
    const code = char.codePointAt(0)!;
    if (code >= 0x20 && code <= 0x7e) out += char;
    else if (code >= 0xa0 && code <= 0xff) out += char;
    else if (WIN_ANSI_EXTRA[char] !== undefined) out += String.fromCharCode(WIN_ANSI_EXTRA[char]!);
    else if (char === "\t" || char === "\n" || char === "\r") out += " ";
    else out += "?";
  }
  return out;
}

function textWidth(winAnsi: string, size: number, bold: boolean): number {
  const table = bold ? HELVETICA_BOLD : HELVETICA;
  let units = 0;
  for (const char of winAnsi) {
    const code = char.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) units += table[code - 0x20]!;
    else if (code === 0x85 || code === 0x97) units += 1000;
    else units += 556;
  }
  return (units * size) / 1000;
}

/** Shortened with "…" until it fits, so a long name never runs into the next column. */
function fit(winAnsi: string, size: number, bold: boolean, room: number): string {
  if (textWidth(winAnsi, size, bold) <= room) return winAnsi;
  const ellipsis = "\x85";
  let cut = winAnsi;
  while (cut.length > 0 && textWidth(cut + ellipsis, size, bold) > room) cut = cut.slice(0, -1);
  return cut + ellipsis;
}

/** One line if it fits; otherwise split at the space that best balances two lines. */
function wrapInTwo(label: string, size: number, room: number): string[] {
  const text = toWinAnsi(label);
  if (textWidth(text, size, true) <= room) return [label];
  const words = label.split(" ");
  let best: string[] = [label];
  let bestWidest = Infinity;
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const widest = Math.max(...lines.map((l) => textWidth(toWinAnsi(l), size, true)));
    if (widest < bestWidest) {
      best = lines;
      bestWidest = widest;
    }
  }
  return best;
}

function wrapText(text: string, size: number, bold: boolean, room: number): string[] {
  const lines: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    let width = 0;
    let lastSpace = -1;
    while (end < text.length) {
      width += textWidth(text[end]!, size, bold);
      if (width > room && end > start) break;
      if (text[end] === " ") lastSpace = end;
      end++;
    }
    const split = end < text.length && lastSpace > start ? lastSpace : end;
    lines.push(text.slice(start, split));
    start = split;
    while (text[start] === " ") start++;
  }
  return lines.length ? lines : [""];
}

function escapeText(winAnsi: string): string {
  return winAnsi.replace(/[\\()]/g, (c) => `\\${c}`);
}

const n = (value: number) => (Math.round(value * 100) / 100).toString();
const rgb = ([r, g, b]: Rgb) => `${n(r)} ${n(g)} ${n(b)}`;

class Page {
  ops: string[] = [];

  rect(x: number, y: number, w: number, h: number, fill: Rgb) {
    this.ops.push(`${rgb(fill)} rg ${n(x)} ${n(y)} ${n(w)} ${n(h)} re f`);
  }

  line(x1: number, y1: number, x2: number, y2: number, colour: Rgb, width = 0.6) {
    this.ops.push(`${rgb(colour)} RG ${n(width)} w ${n(x1)} ${n(y1)} m ${n(x2)} ${n(y2)} l S`);
  }

  text(winAnsi: string, x: number, y: number, size: number, bold: boolean, colour: Rgb) {
    this.ops.push(
      `BT /${bold ? "F2" : "F1"} ${n(size)} Tf ${rgb(colour)} rg ${n(x)} ${n(y)} Td (${escapeText(winAnsi)}) Tj ET`,
    );
  }

  /** Text placed in a cell: left, right or centred, vertically centred. */
  cell(
    value: string | number,
    x: number,
    w: number,
    top: number,
    h: number,
    opts: { align: "left" | "right" | "center"; size: number; bold: boolean; colour: Rgb },
  ) {
    this.cellLines(
      [fit(toWinAnsi(String(value)), opts.size, opts.bold, w - PAD * 2)],
      x,
      w,
      top,
      h,
      opts,
    );
  }

  cellLines(
    lines: string[],
    x: number,
    w: number,
    top: number,
    h: number,
    opts: { align: "left" | "right" | "center"; size: number; bold: boolean; colour: Rgb },
  ) {
    const leading = opts.size + 2;
    const firstBaseline = top - h / 2 - opts.size * 0.35 + ((lines.length - 1) * leading) / 2;
    lines.forEach((text, i) => {
      if (!text) return;
      const width = textWidth(text, opts.size, opts.bold);
      const tx =
        opts.align === "left"
          ? x + PAD
          : opts.align === "right"
            ? x + w - PAD - width
            : x + (w - width) / 2;
      this.text(text, tx, firstBaseline - i * leading, opts.size, opts.bold, opts.colour);
    });
  }
}

/** Lays the table out over as many A4 pages as it needs and returns the PDF. */
export function renderTablePdf(report: PdfTableReport): Uint8Array {
  return renderSectionPdf([report], false);
}

/** Builds a landscape download with readable columns and repeated headers. */
export function detailPdfDownload(
  filename: string,
  heading: string,
  notes: string[],
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): Response {
  const cache = { "Cache-Control": "no-store, private" };
  const tooLarge = () =>
    Response.json(
      {
        error: "too_large",
        message: "This PDF is too large. Narrow the filters or download Excel or CSV.",
      },
      { status: 422, headers: cache },
    );
  if (rows.length > MAX_DETAIL_ROWS) return tooLarge();
  const columns = headers.map((header): PdfColumn => {
    const label = friendlyHeader(header);
    const numeric = /(?:^|_)(?:count|size|ms|longitude|latitude)$/.test(header);
    const weight = DETAIL_WIDTHS[header] ?? (numeric ? 78 : 108);
    return { label, align: numeric ? "right" : "left", weight };
  });
  const pdf = renderDetailPdf(
    { heading, notes: [...notes, `Records: ${rows.length.toLocaleString("en-PH")}`] },
    columns,
    rows,
  );
  if (pdf.byteLength > MAX_DETAIL_BYTES) return tooLarge();
  return new Response(pdf.buffer as ArrayBuffer, {
    headers: {
      ...cache,
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}

/** Places wide reports in column groups that share the same row numbers. */
function renderDetailPdf(
  report: Omit<PdfTableReport, "columns" | "rows" | "total" | "band">,
  columns: PdfColumn[],
  rows: readonly (readonly unknown[])[],
): Uint8Array {
  const tableWidth = PAGE_H - MARGIN * 2;
  const numbered = columns.reduce((sum, col) => sum + col.weight, 0) > tableWidth;
  const rowNumber: PdfColumn = { label: "Row", align: "right", weight: 39 };
  const groups: { start: number; columns: PdfColumn[] }[] = [];
  let remaining = 0;
  for (const [i, column] of columns.entries()) {
    if (column.weight > remaining) {
      groups.push({ start: i, columns: numbered ? [rowNumber] : [] });
      remaining = tableWidth - (numbered ? rowNumber.weight : 0);
    }
    groups.at(-1)!.columns.push(column);
    remaining -= column.weight;
  }

  return renderSectionPdf(
    groups.map(({ start, columns }, i) => ({
      ...report,
      band: numbered ? `Column group ${i + 1} of ${groups.length}` : report.heading,
      columns,
      rows: rows.map((row, index) => {
        const cells = row.slice(start, start + columns.length - Number(numbered));
        const values = cells.map((value) =>
          typeof value === "number" ? value : String(value ?? ""),
        );
        return numbered ? [index + 1, ...values] : values;
      }),
    })),
    true,
  );
}

function renderSectionPdf(reports: PdfTableReport[], landscape: boolean): Uint8Array {
  const pageWidth = landscape ? PAGE_H : PAGE_W;
  const pageHeight = landscape ? PAGE_W : PAGE_H;
  const pages: Page[] = [];
  for (const report of reports) renderSection(report, pageWidth, pageHeight, landscape, pages);

  const heading = reports[0]!.heading;
  pages.forEach((p, i) => {
    const label = toWinAnsi(`Page ${i + 1} of ${pages.length}`);
    const width = textWidth(label, 8, false);
    p.text(label, pageWidth - MARGIN - width, 28, 8, false, MUTED);
    p.text(toWinAnsi(heading), MARGIN, 28, 8, false, MUTED);
  });
  return assemble(pages, heading, pageWidth, pageHeight, landscape);
}

function renderSection(
  report: PdfTableReport,
  pageWidth: number,
  pageHeight: number,
  wrapCells: boolean,
  pages: Page[],
) {
  const tableWidth = pageWidth - MARGIN * 2;
  const weightSum = report.columns.reduce((acc, c) => acc + c.weight, 0);
  const widths = report.columns.map((c) => (tableWidth * c.weight) / weightSum);
  const lefts = widths.map((_, i) => MARGIN + widths.slice(0, i).reduce((a, b) => a + b, 0));

  let page = new Page();
  let y = pageHeight - MARGIN;

  // Heading and notes, on the first page only.
  page.text(fit(toWinAnsi(report.heading), 15, true, tableWidth), MARGIN, y - 15, 15, true, INK);
  y -= 24;
  for (const note of report.notes) {
    const lines = wrapCells
      ? wrapText(toWinAnsi(note), 9.5, false, tableWidth)
      : [fit(toWinAnsi(note), 9.5, false, tableWidth)];
    for (const line of lines) {
      page.text(line, MARGIN, y - 10, 9.5, false, MUTED);
      y -= 14;
    }
  }
  y -= 10;

  /*
    A header too long for its column ("No. of Pet Owner Registered") goes onto
    two lines rather than being cut short, and the header row grows to fit.
  */
  const headLines = report.columns.map((column, i) => {
    const room = widths[i]! - PAD * 2;
    return wrapCells
      ? wrapText(toWinAnsi(column.label), HEAD_SIZE, true, room)
      : wrapInTwo(column.label, HEAD_SIZE, room).map((line) =>
          fit(toWinAnsi(line), HEAD_SIZE, true, room),
        );
  });
  const headH = wrapCells
    ? Math.max(HEAD_H, Math.max(...headLines.map((lines) => lines.length)) * 12 + 12)
    : headLines.some((lines) => lines.length > 1)
      ? HEAD_H_TWO_LINES
      : HEAD_H;

  const drawTableTop = (continued: boolean) => {
    page.rect(MARGIN, y - BAND_H, tableWidth, BAND_H, TEAL);
    page.cell(
      continued ? `${report.band} (continued)` : report.band,
      MARGIN,
      tableWidth,
      y,
      BAND_H,
      {
        align: "center",
        size: 11,
        bold: true,
        colour: WHITE,
      },
    );
    y -= BAND_H;
    page.line(MARGIN, y, MARGIN + tableWidth, y, WHITE, 0.8);
    page.rect(MARGIN, y - headH, tableWidth, headH, TEAL);
    headLines.forEach((lines, i) => {
      page.cellLines(lines, lefts[i]!, widths[i]!, y, headH, {
        align: "center",
        size: HEAD_SIZE,
        bold: true,
        colour: WHITE,
      });
      if (i > 0) page.line(lefts[i]!, y, lefts[i]!, y - headH, WHITE, 0.8);
    });
    y -= headH;
  };

  const drawRow = (
    cells: (string | number)[],
    h: number,
    size: number,
    bold: boolean,
    lines?: string[][],
  ) => {
    report.columns.forEach((column, i) => {
      const style = {
        align: column.align,
        size,
        bold,
        colour: INK,
      };
      if (lines) page.cellLines(lines[i]!, lefts[i]!, widths[i]!, y, h, style);
      else page.cell(cells[i] ?? "", lefts[i]!, widths[i]!, y, h, style);
      if (i > 0) page.line(lefts[i]!, y, lefts[i]!, y - h, GRID);
    });
    y -= h;
    page.line(MARGIN, y, MARGIN + tableWidth, y, GRID);
  };

  const newPage = () => {
    pages.push(page);
    page = new Page();
    y = pageHeight - MARGIN;
    drawTableTop(true);
  };

  drawTableTop(false);
  const rowSize = wrapCells ? 9 : 10;
  for (const row of report.rows) {
    const lines = wrapCells
      ? widths.map((width, i) =>
          wrapText(toWinAnsi(String(row[i] ?? "")), rowSize, false, width - PAD * 2),
        )
      : undefined;
    const height = lines
      ? Math.max(ROW_H, Math.max(...lines.map((cell) => cell.length)) * (rowSize + 2) + 8)
      : ROW_H;
    if (y - height < BOTTOM) newPage();
    drawRow(row, height, rowSize, false, lines);
  }
  if (report.total) {
    if (y - TOTAL_H < BOTTOM) newPage();
    drawRow(report.total, TOTAL_H, 13, true);
  } else if (!report.rows.length) {
    page.cell("No matching records.", MARGIN, tableWidth, y, ROW_H, {
      align: "left",
      size: rowSize,
      bold: false,
      colour: MUTED,
    });
  }
  pages.push(page);
}

/** The PDF objects, cross-reference table and trailer around the pages. */
function assemble(
  pages: Page[],
  title: string,
  width: number,
  height: number,
  compress: boolean,
): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };

  const catalog = add(""); // filled in once the page tree's number is known
  const tree = add("");
  const regular = add(
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  );
  const bold = add(
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
  );
  const info = add(`<< /Title (${escapeText(toWinAnsi(title))}) /Producer (IdentiPet) >>`);

  const kids: number[] = [];
  for (const page of pages) {
    const ops = page.ops.join("\n");
    const content = compress ? deflateSync(Buffer.from(ops, "latin1")).toString("latin1") : ops;
    const filter = compress ? " /Filter /FlateDecode" : "";
    const stream = add(`<< /Length ${content.length}${filter} >>\nstream\n${content}\nendstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${width} ${height}] ` +
          `/Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${stream} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] =
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  // Every character is one byte (WinAnsi), so string offsets are byte offsets.
  let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\n`;
  out += `startxref\n${xref}\n%%EOF\n`;

  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return bytes;
}
