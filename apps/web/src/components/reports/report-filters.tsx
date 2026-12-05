"use client";

import { Card } from "@/components/ui/primitives";
import { MONTH_NAMES } from "@identipet/domain";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";

const SELECT =
  "border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 py-2 text-sm disabled:opacity-60";

type Values = { barangay: string; year: string; month: string };

const same = (a: Values, b: Values) =>
  a.barangay === b.barangay && a.year === b.year && a.month === b.month;

/**
 * The Reports page's barangay, year and month, applied as soon as one is
 * picked — there is no "Apply filters" step to forget.
 *
 * The choice lives in the address (replaced, not pushed, so Back leaves the
 * page instead of stepping through every pick), and every download link is
 * rendered from it on the server.
 *
 * ## The downloads are held while the page catches up
 *
 * A pick shows in its dropdown at once, but the links below still carry the
 * previous choice until the server has rendered the new one. A click in that
 * gap would download the old scope — the whole city instead of the barangay
 * just picked, and for a register that is every household's name. So the
 * links (`children`) are made inert and dimmed until the page answers for
 * exactly what the dropdowns show.
 *
 * ## The dropdowns follow the address
 *
 * `initial` is what the address says; `picked` is a choice not yet answered.
 * Once nothing is in flight the picks are dropped, so a change that did not
 * come from here — Back, a link — shows in the dropdowns too.
 *
 * Month waits for a year: "March" alone would be every March ever, which the
 * export refuses, so it is not offered until there is a year to go with it.
 */
export function ReportFilters({
  barangays,
  years,
  initial,
  keep,
  scope,
  children,
}: {
  barangays: readonly { id: string; name: string }[];
  years: readonly number[];
  initial: Values;
  /** Other parameters on the page (the performance overview's), carried along. */
  keep: Record<string, string>;
  /** The sentence saying what the downloads cover, rendered for `initial`. */
  scope: ReactNode;
  /** The downloads, rendered for `initial`. */
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [picked, setPicked] = useState<Values | null>(null);
  const [pending, startTransition] = useTransition();

  const initialKey = `${initial.barangay}|${initial.year}|${initial.month}`;
  useEffect(() => {
    // Nothing in flight: whatever the address now says is the truth.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!pending) setPicked(null);
  }, [initialKey, pending]);

  const values = picked ?? initial;
  const stale = picked !== null && !same(picked, initial);

  function choose(next: Partial<Values>) {
    const merged = { ...values, ...next };
    if (merged.year === "") merged.month = "";
    setPicked(merged);

    const query = new URLSearchParams(keep);
    for (const key of ["barangay", "year", "month"] as const) {
      if (merged[key] !== "") query.set(key, merged[key]);
    }
    const search = query.toString();
    startTransition(() => {
      router.replace(search ? `${pathname}?${search}` : pathname, { scroll: false });
    });
  }

  const held = stale ? "pointer-events-none opacity-50 transition-opacity" : "transition-opacity";

  return (
    <>
      <Card>
        <form
          className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr] sm:items-end"
          onSubmit={(event) => event.preventDefault()}
        >
          {Object.entries(keep).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <div>
            <label htmlFor="report-barangay" className="text-sm font-medium">
              Barangay
            </label>
            <select
              id="report-barangay"
              name="barangay"
              value={values.barangay}
              onChange={(event) => choose({ barangay: event.target.value })}
              className={`${SELECT} mt-1`}
            >
              <option value="">All barangays</option>
              {barangays.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="report-year" className="text-sm font-medium">
              Year
            </label>
            <select
              id="report-year"
              name="year"
              value={values.year}
              onChange={(event) => choose({ year: event.target.value })}
              className={`${SELECT} mt-1`}
            >
              <option value="">All years</option>
              {years.map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="report-month" className="text-sm font-medium">
              Month
            </label>
            <select
              id="report-month"
              name="month"
              value={values.month}
              disabled={values.year === ""}
              onChange={(event) => choose({ month: event.target.value })}
              className={`${SELECT} mt-1`}
            >
              <option value="">{values.year === "" ? "Choose a year first" : "All months"}</option>
              {MONTH_NAMES.map((name, index) => (
                <option key={name} value={index + 1}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <noscript>
            <button
              type="submit"
              className="bg-primary-solid text-primary-fg min-h-11 rounded-lg px-4 py-2 text-sm font-medium"
            >
              Apply filters
            </button>
          </noscript>
        </form>
        <div className={held} aria-busy={stale}>
          {stale ? (
            <p className="text-text-muted mt-3 text-sm" role="status">
              Updating the downloads for your choice…
            </p>
          ) : (
            scope
          )}
        </div>
      </Card>
      <div
        className={held}
        aria-busy={stale}
        inert={stale}
        data-testid="report-downloads"
        data-stale={stale ? "true" : "false"}
      >
        {children}
      </div>
    </>
  );
}
