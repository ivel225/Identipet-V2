"use client";

/**
 * Print this page.
 *
 * A browser's own print is buried in a menu on a phone, and the office prints
 * records for owners and pounds. The print styles in globals.css decide what
 * the sheet contains; this only opens the dialog. It is itself left off the
 * paper, like every button.
 */
export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
    >
      Print
    </button>
  );
}
