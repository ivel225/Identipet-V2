import { deflateRawSync } from "node:zlib";

/**
 * An analyst-grade Excel workbook (.xlsx) of one report, written by hand like
 * the CSV and the PDF.
 *
 * A CSV cannot carry formatting: Excel opens it with narrow columns, raw
 * snake_case headings and every value guessed at. This writes what an analyst
 * would hand over instead:
 *
 *   * a title, the scope and when it was generated, above the data;
 *   * optional key figures, large, before the detail;
 *   * the data as a real Excel table — sort and filter buttons, banded rows
 *     that stay banded after sorting — under a frozen teal header;
 *   * numbers as numbers with thousands separators, shares as percentages,
 *     dates as real dates (so they sort and filter as dates), text as text;
 *   * in-cell bars on the count columns of the summaries, and a bold total;
 *   * printing set to fit the page width, repeating the header, numbered;
 *   * an "About" sheet: what the report is, what each column means, and how
 *     it was counted.
 *
 * An .xlsx file is a ZIP of XML parts. Only the parts Excel needs are written,
 * deflated with Node's own zlib, so no library is needed. Every value is a typed
 * cell, never a formula, so a value starting with "=" is shown as text — the
 * protection the CSV gets from its tab prefix.
 */

export interface XlsxSheet {
  /** The worksheet tab's name. */
  sheetName: string;
  title: string;
  notes: string[];
  headers: readonly string[];
  rows: readonly (readonly unknown[])[];
  /** A closing row printed bold, e.g. ["TOTAL", 31, 29, 2]. */
  total?: readonly (string | number)[];
  /** Key figures shown large above the table. */
  highlights?: readonly { label: string; value: number | string }[];
  /** Columns (by index) holding a share of the total, 0–1, shown as percentages. */
  percentColumns?: readonly number[];
  /** Columns (by index) given in-cell bars, to compare rows at a glance. */
  dataBars?: readonly number[];
  /** The About sheet: what the report is and how to read it. */
  about?: readonly { label: string; text: string }[];
  /**
   * How to read each column, by its raw header ("registered_on"). A column
   * not listed is text and is written exactly as given: a pet named
   * "2026-12-04" or "no" stays that name. Real JS numbers are numbers in any
   * column.
   */
  columnTypes?: Readonly<Record<string, XlsxColumnType>>;
}

/**
 * date / dateTime: a pilot-clock "YYYY-MM-DD[ hh:mm[:ss[.mmm]]]" becomes a real
 *   Excel date; anything else in the column stays text.
 * code: "nothing_to_sync" reads "Nothing to sync", "dog" reads "Dog".
 * yesNo: "yes" / "no" read "Yes" / "No".
 */
export type XlsxColumnType = "text" | "date" | "dateTime" | "code" | "yesNo";

/**
 * The most rows one Excel download carries. Beyond it the CSV is the right
 * file: the workbook is built in memory, and a hosted function's response
 * has a size limit.
 */
export const XLSX_MAX_ROWS = 20_000;

export function xlsxTooLargeMessage(rows: number): string {
  return `This export has ${rows.toLocaleString("en-US")} rows, more than an Excel download can hold (${XLSX_MAX_ROWS.toLocaleString("en-US")}). Narrow the filters, or download the CSV.`;
}

/**
 * The largest finished file sent, under the hosted function's 4.5 MB response
 * limit. Row count alone does not settle it: long, varied text compresses
 * less, so the built file itself is measured.
 */
export const XLSX_MAX_BYTES = 4_000_000;

export function xlsxTooHeavyMessage(bytes: number): string {
  return `This Excel file would be ${(bytes / 1_000_000).toFixed(1)} MB, more than one download can carry (${XLSX_MAX_BYTES / 1_000_000} MB). Narrow the filters, or download the CSV.`;
}

/** The refusal for an Excel export that is too large; sent before any audit entry. */
export function xlsxRefusal(message: string): Response {
  return Response.json(
    { error: "too_large", message },
    { status: 422, headers: { "Cache-Control": "no-store, private" } },
  );
}

export const XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const TEAL = "FF114B52";
const GRID = "FFD9DDE3";
const TOTAL_FILL = "FFE8F0F1";
const BAR = "FF6FA8B0";

/* Indexes into cellXfs below. */
const S = {
  title: 1,
  note: 2,
  header: 3,
  text: 4,
  integer: 5,
  decimal: 6,
  totalText: 7,
  totalNumber: 8,
  percent: 9,
  totalPercent: 10,
  date: 11,
  dateTime: 12,
  kpiLabel: 13,
  kpiValue: 14,
  aboutLabel: 15,
  aboutText: 16,
} as const;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="0.0%"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/><numFmt numFmtId="166" formatCode="yyyy-mm-dd hh:mm:ss.000"/></numFmts>
<fonts count="8">
<font><sz val="11"/><color rgb="FF111827"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="16"/><color rgb="${TEAL}"/><name val="Calibri"/><family val="2"/></font>
<font><i/><sz val="9"/><color rgb="FF6B7280"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FF111827"/><name val="Calibri"/><family val="2"/></font>
<font><sz val="9"/><color rgb="FF6B7280"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="18"/><color rgb="${TEAL}"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="${TEAL}"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="4">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="${TEAL}"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="${TOTAL_FILL}"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="4">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="${GRID}"/></left><right style="thin"><color rgb="${GRID}"/></right><top style="thin"><color rgb="${GRID}"/></top><bottom style="thin"><color rgb="${GRID}"/></bottom><diagonal/></border>
<border><left style="thin"><color rgb="${GRID}"/></left><right style="thin"><color rgb="${GRID}"/></right><top style="medium"><color rgb="${TEAL}"/></top><bottom style="medium"><color rgb="${TEAL}"/></bottom><diagonal/></border>
<border><left/><right/><top/><bottom style="thin"><color rgb="${GRID}"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="17">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
<xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>
<xf numFmtId="0" fontId="4" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
<xf numFmtId="3" fontId="4" fillId="3" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>
<xf numFmtId="164" fontId="4" fillId="3" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
<xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
<xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="bottom"/></xf>
<xf numFmtId="3" fontId="6" fillId="0" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="0" fontId="7" fillId="0" borderId="3" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="3" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
<dxfs count="0"/>
<tableStyles count="0" defaultTableStyle="TableStyleLight1" defaultPivotStyle="PivotStyleLight16"/>
</styleSheet>`;

/**
 * "owner_id" → "Owner ID", "lookup_retrieval_ms" → "Lookup retrieval (ms)".
 * A heading already written for people ("No. of Dog") is left as it is.
 */
export function friendlyHeader(header: string): string {
  if (!header.includes("_") && header !== header.toLowerCase()) return header;
  const words = header.split("_").filter(Boolean);
  const unit = words.at(-1) === "ms" ? words.pop() : undefined;
  const ACRONYMS: Record<string, string> = { id: "ID", nfc: "NFC", url: "URL", api: "API" };
  const text = words
    .map((word, i) => ACRONYMS[word] ?? (i === 0 ? word[0]!.toUpperCase() + word.slice(1) : word))
    .join(" ");
  return unit ? `${text} (ms)` : text;
}

/**
 * Only real numbers become number cells. A string stays text even when it
 * looks numeric — an app version "1.0" must not turn into 1, nor a code with
 * a leading zero lose it.
 */
function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const DAY_MS = 86_400_000;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

/**
 * A pilot-clock date ("2026-03-10") or date-time ("2026-03-10 14:03:07.512")
 * as an Excel serial, so the column sorts and filters as dates. These strings
 * are already on the pilot city's clock, so they are read as written, with no
 * time-zone shift. Anything else — an ISO instant with a zone — stays text.
 */
function asDate(value: unknown): { serial: number; withTime: boolean } | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(
    value,
  );
  if (!match) return null;
  const [, y, mo, d, h, mi, s, ms] = match;
  const at = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h ?? 0),
    Number(mi ?? 0),
    Number(s ?? 0),
    Number((ms ?? "0").padEnd(3, "0")),
  );
  const check = new Date(at);
  if (check.getUTCMonth() !== Number(mo) - 1 || check.getUTCDate() !== Number(d)) return null;
  return { serial: (at - EXCEL_EPOCH) / DAY_MS, withTime: h !== undefined };
}

function display(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

type Cell =
  | { kind: "number"; value: number }
  | { kind: "date"; serial: number; withTime: boolean }
  | { kind: "text"; text: string };

/** One data cell, read as its column says. */
function typedCell(value: unknown, type: XlsxColumnType): Cell {
  const number = asNumber(value);
  if (number !== null) return { kind: "number", value: number };
  if (type === "date" || type === "dateTime") {
    const date = asDate(value);
    if (date) return { kind: "date", ...date };
  }
  if (type === "code") return { kind: "text", text: display(statusText(value)) };
  if (type === "yesNo" && (value === "yes" || value === "no")) {
    return { kind: "text", text: value === "yes" ? "Yes" : "No" };
  }
  return { kind: "text", text: display(value) };
}

/** "nothing_to_sync" → "Nothing to sync", "dog" → "Dog", for the coded columns. */
function statusText(value: unknown): unknown {
  if (typeof value !== "string" || value === "") return value;
  const text = value.replace(/_/g, " ");
  return text[0]!.toUpperCase() + text.slice(1);
}

/** XML text, with the control characters XML 1.0 forbids removed. */
function xml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function column(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

/**
 * Excel reads "_x0041_" in a cell's text as an escaped character ("A"), and
 * drops a bare carriage return. Literal text is protected the way Excel
 * itself writes it: the underscore of such a sequence is escaped, and a
 * carriage return is written as its escape.
 */
function excelText(text: string): string {
  return text.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, "_x005F_").replace(/\r/g, "_x000D_");
}

function textCell(ref: string, text: string, style: number): string {
  if (text === "") return `<c r="${ref}" s="${style}"/>`;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(excelText(text))}</t></is></c>`;
}

function numberCell(ref: string, value: number, style: number): string {
  return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
}

/** A sheet name Excel accepts: at most 31 characters, none of []:*?/\ . */
function safeSheetName(name: string): string {
  return name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31) || "Report";
}

/** Table headers must be unique; a repeat gets " (2)". */
function uniqueHeaders(headers: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((h) => {
    const key = h.toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n === 1 ? h : `${h} (${n})`;
  });
}

export function renderXlsx(input: XlsxSheet): Uint8Array {
  const types = input.headers.map((h) => input.columnTypes?.[h] ?? "text");
  const rows: Cell[][] = input.rows.map((values) =>
    input.headers.map((_, i) => typedCell(values[i], types[i]!)),
  );
  const headers = uniqueHeaders(input.headers.map(friendlyHeader));
  const percent = new Set(input.percentColumns ?? []);
  const width = headers.length;
  const lastColumn = column(width - 1);

  const cellFor = (ref: string, cell: Cell, i: number, total: boolean): string => {
    if (cell.kind === "number") {
      const number = cell.value;
      if (percent.has(i)) return numberCell(ref, number, total ? S.totalPercent : S.percent);
      if (total) return numberCell(ref, number, S.totalNumber);
      return numberCell(
        ref,
        number,
        Number.isInteger(number) && Math.abs(number) < 1e15 ? S.integer : S.decimal,
      );
    }
    if (cell.kind === "date") {
      return numberCell(ref, cell.serial, cell.withTime ? S.dateTime : S.date);
    }
    return textCell(ref, cell.text, total ? S.totalText : S.text);
  };
  const totalCell = (value: unknown): Cell =>
    asNumber(value) !== null
      ? { kind: "number", value: value as number }
      : { kind: "text", text: display(value) };

  const lines: string[] = [];
  let r = 0;
  /** Adds the next row; `cells` gets that row's number to build its references. */
  const row = (cells: (n: number) => string, height?: number) => {
    r += 1;
    const ht = height ? ` ht="${height}" customHeight="1"` : "";
    lines.push(`<row r="${r}"${ht}>${cells(r)}</row>`);
  };

  row((n) => textCell(`A${n}`, input.title, S.title), 26);
  for (const note of input.notes) row((n) => textCell(`A${n}`, note, S.note));

  if (input.highlights && input.highlights.length > 0) {
    const highlights = input.highlights.slice(0, Math.max(width, 1));
    row(() => "", 8);
    row((n) =>
      highlights.map((h, i) => textCell(`${column(i)}${n}`, h.label, S.kpiLabel)).join(""),
    );
    row(
      (n) =>
        highlights
          .map((h, i) =>
            typeof h.value === "number"
              ? numberCell(`${column(i)}${n}`, h.value, S.kpiValue)
              : textCell(`${column(i)}${n}`, h.value, S.kpiValue),
          )
          .join(""),
      28,
    );
  }

  row(() => "", 10);
  const headerRow = r + 1;
  row((n) => headers.map((h, i) => textCell(`${column(i)}${n}`, h, S.header)).join(""), 32);
  for (const values of rows) {
    row((n) => headers.map((_, i) => cellFor(`${column(i)}${n}`, values[i]!, i, false)).join(""));
  }
  // A table needs at least one row under its header.
  if (rows.length === 0) row((n) => textCell(`A${n}`, "No records match this report.", S.text));
  const lastDataRow = r;

  if (input.total) {
    const total = input.total;
    row(
      (n) =>
        headers
          .map((_, i) =>
            i === 0
              ? textCell(`A${n}`, String(total[0] ?? ""), S.totalText)
              : cellFor(`${column(i)}${n}`, totalCell(total[i]), i, true),
          )
          .join(""),
      24,
    );
  }

  // As wide as the longest value or heading, within reason.
  const widths = headers.map((h, i) => {
    let longest = Math.min(h.length, 28);
    for (const values of rows) {
      const cell = values[i]!;
      const shown =
        cell.kind === "number"
          ? percent.has(i)
            ? 6
            : Number.isInteger(cell.value)
              ? cell.value.toLocaleString("en-US").length
              : Math.min(String(cell.value).length, 14)
          : cell.kind === "date"
            ? cell.withTime
              ? 23
              : 10
            : cell.text.length;
      longest = Math.max(longest, shown);
    }
    const total = input.total?.[i];
    if (total !== undefined) {
      const shownTotal =
        typeof total === "number" && !percent.has(i)
          ? total.toLocaleString("en-US")
          : String(total);
      longest = Math.max(longest, percent.has(i) ? 6 : shownTotal.length + 2);
    }
    return Math.min(Math.max(longest + 4, 11), 60);
  });

  const bars = (input.dataBars ?? [])
    .filter((i) => i > 0 && i < width && rows.length > 0)
    .map(
      (i, p) =>
        `<conditionalFormatting sqref="${column(i)}${headerRow + 1}:${column(i)}${lastDataRow}"><cfRule type="dataBar" priority="${p + 1}"><dataBar minLength="0" maxLength="100"><cfvo type="num" val="0"/><cfvo type="max"/><color rgb="${BAR}"/></dataBar></cfRule></conditionalFormatting>`,
    )
    .join("");

  /*
    Up to a dozen or so columns print on one page width. A wider sheet (the
    timing exports have thirty-odd) would shrink to unreadable, so it prints
    at full size across pages instead, the header row repeated on each.
  */
  const fitsOnePage = width <= 14;

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><tabColor rgb="${TEAL}"/><pageSetUpPr fitToPage="${fitsOnePage ? 1 : 0}"/></sheetPr>
<dimension ref="A1:${lastColumn}${r}"/>
<sheetViews><sheetView workbookViewId="0" showGridLines="0" tabSelected="1"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${headerRow + 1}" sqref="A${headerRow + 1}"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="18" customHeight="1"/>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>
<sheetData>${lines.join("")}</sheetData>
${bars}
<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="${width > 6 ? "landscape" : "portrait"}"${fitsOnePage ? ' fitToWidth="1" fitToHeight="0"' : ""}/>
<headerFooter><oddFooter>&amp;L&amp;8${xml(input.title)}&amp;R&amp;8Page &amp;P of &amp;N</oddFooter></headerFooter>
<tableParts count="1"><tablePart r:id="rId1"/></tableParts>
</worksheet>`;

  const table = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="ReportData" displayName="ReportData" ref="A${headerRow}:${lastColumn}${lastDataRow}" headerRowCount="1">
<autoFilter ref="A${headerRow}:${lastColumn}${lastDataRow}"/>
<tableColumns count="${width}">${headers.map((h, i) => `<tableColumn id="${i + 1}" name="${xml(h)}"/>`).join("")}</tableColumns>
<tableStyleInfo name="TableStyleLight1" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/>
</table>`;

  const about = input.about && input.about.length > 0 ? input.about : null;
  const aboutXml = about
    ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><tabColor rgb="FF9CA3AF"/><pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="18"/>
<cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="2" width="90" customWidth="1"/></cols>
<sheetData><row r="1" ht="26" customHeight="1">${textCell("A1", `About: ${input.title}`, S.title)}</row><row r="2" ht="8" customHeight="1"/>${about
        .map(
          (item, i) =>
            `<row r="${i + 3}">${textCell(`A${i + 3}`, item.label, S.aboutLabel)}${textCell(`B${i + 3}`, item.text, S.aboutText)}</row>`,
        )
        .join("")}</sheetData>
<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>
</worksheet>`
    : null;

  const name = safeSheetName(input.sheetName);
  const quoted = `'${name.replace(/'/g, "''")}'`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<bookViews><workbookView activeTab="0"/></bookViews>
<sheets><sheet name="${xml(name)}" sheetId="1" r:id="rId1"/>${about ? `<sheet name="About" sheetId="2" r:id="rId3"/>` : ""}</sheets>
<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">${xml(quoted)}!$${headerRow}:$${headerRow}</definedName></definedNames>
</workbook>`;

  const files: [string, string][] = [
    [
      "[Content_Types].xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
${about ? `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>\n` : ""}<Override PartName="/xl/tables/table1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`,
    ],
    [
      "_rels/.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`,
    ],
    [
      "docProps/core.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(input.title)}</dc:title><dc:creator>IdentiPet · City Veterinary Office</dc:creator></cp:coreProperties>`,
    ],
    ["xl/workbook.xml", workbook],
    [
      "xl/_rels/workbook.xml.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
${about ? `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>\n` : ""}</Relationships>`,
    ],
    ["xl/styles.xml", STYLES],
    ["xl/worksheets/sheet1.xml", sheetXml],
    [
      "xl/worksheets/_rels/sheet1.xml.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/>
</Relationships>`,
    ],
    ["xl/tables/table1.xml", table],
  ];
  if (aboutXml) files.push(["xl/worksheets/sheet2.xml", aboutXml]);
  return zip(files);
}

/* ---------- A minimal ZIP (deflated with Node's zlib) ---------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(files: [string, string][]): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  // 1 January 2026, 00:00 — a fixed DOS timestamp, so equal content gives equal bytes.
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const [name, content] of files) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(content);
    const crc = crc32(data);
    // Sheet XML compresses about tenfold, which keeps a large register within
    // a hosted function's response limit.
    const packed = deflateRawSync(data, { level: 6 });

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 8, true); // deflate
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, packed.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, packed);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true); // version made by
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(10, 8, true); // deflate
    entry.setUint16(12, dosTime, true);
    entry.setUint16(14, dosDate, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, packed.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), nameBytes);

    offset += 30 + nameBytes.length + packed.length;
  }

  const centralSize = central.reduce((n, part) => n + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
