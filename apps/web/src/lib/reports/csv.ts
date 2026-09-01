import "server-only";

/**
 * CSV generation.
 *
 * Written by hand rather than pulled from a package because the escaping rules
 * are short and the failure modes are specific to this data.
 */

/**
 * Escapes one field for CSV.
 *
 * Two things worth naming:
 *
 * 1. RFC 4180 quoting — wrap in quotes when the value contains a comma, quote,
 *    or newline, and double any embedded quote. Distinguishing marks are free
 *    text and routinely contain commas.
 *
 * 2. Formula injection. A value beginning =, +, -, or @ is executed as a
 *    formula when the file is opened in Excel or Sheets. A pet named "=cmd|..."
 *    is far-fetched; a distinguishing mark recorded as "-large scar" is not,
 *    and Excel will still try to evaluate it. Prefixing a tab neutralises this
 *    without changing what a human reads.
 */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return "";

  let text = String(value);

  if (/^[=+\-@\t\r]/.test(text)) {
    text = `\t${text}`;
  }

  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }

  return text;
}

export function toCsv(headers: readonly string[], rows: readonly unknown[][]): string {
  const lines = [headers.map(csvField).join(",")];
  for (const row of rows) lines.push(row.map(csvField).join(","));
  // CRLF per RFC 4180, and a BOM so Excel on Windows reads UTF-8 correctly —
  // without it, names with accents arrive mangled.
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** Filename-safe timestamp, e.g. 2026-09-01T0714. */
export function stampFor(date: Date): string {
  return date.toISOString().slice(0, 16).replace(":", "");
}
