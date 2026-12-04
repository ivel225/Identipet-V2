"use client";

import { useState } from "react";
import Link from "next/link";
import {
  DEFAULT_PAGE_SIZE,
  MONTH_NAMES,
  type RegistrationSummary,
  type RegistrationTally,
} from "@identipet/domain";
import { ClientPagination } from "@/components/ui/client-pagination";

/**
 * Registrations by month for one year, and by year overall.
 *
 * A table, not a chart: the figures are what the office reports upward, and a
 * table reads them exactly, to a screen reader as well. The thin bar in each
 * row is only a shape to scan the year by.
 *
 * Archived records are counted in their own columns, never folded into the
 * live ones and never dropped — an animal archived in June was still
 * registered in March.
 *
 * The year is chosen with plain links (`?year=`), so this stays a server
 * component and works before any script has loaded.
 */

const NUM = "py-2.5 pr-3 text-right tabular-nums";

function total(t: RegistrationTally): number {
  return t.pets + t.petsArchived + t.owners + t.ownersArchived;
}

function Figure({ value, muted = false }: { value: number; muted?: boolean }) {
  return <span className={value === 0 || muted ? "text-text-subtle" : ""}>{value}</span>;
}

function TallyCells({ tally }: { tally: RegistrationTally }) {
  return (
    <>
      <td className={NUM}>
        <Figure value={tally.pets} />
      </td>
      <td className={NUM}>
        <Figure value={tally.petsArchived} muted />
      </td>
      <td className={NUM}>
        <Figure value={tally.owners} />
      </td>
      <td className={NUM}>
        <Figure value={tally.ownersArchived} muted />
      </td>
    </>
  );
}

function Head({ first }: { first: string }) {
  return (
    <thead>
      <tr className="border-border-base text-text-subtle border-b text-left text-xs">
        <th scope="col" className="py-2.5 pr-3 font-medium">
          {first}
        </th>
        <th scope="col" className="py-2.5 pr-3 text-right font-medium">
          Pets
        </th>
        <th scope="col" className="py-2.5 pr-3 text-right font-medium">
          Pets archived
        </th>
        <th scope="col" className="py-2.5 pr-3 text-right font-medium">
          Owners
        </th>
        <th scope="col" className="py-2.5 pr-3 text-right font-medium">
          Owners archived
        </th>
      </tr>
    </thead>
  );
}

export function RegistrationsCard({ summary }: { summary: RegistrationSummary }) {
  const [yearPage, setYearPage] = useState(1);
  const yearTotals = summary.months.reduce(
    (sum, m) => ({
      pets: sum.pets + m.pets,
      petsArchived: sum.petsArchived + m.petsArchived,
      owners: sum.owners + m.owners,
      ownersArchived: sum.ownersArchived + m.ownersArchived,
    }),
    { pets: 0, petsArchived: 0, owners: 0, ownersArchived: 0 },
  );
  const busiest = Math.max(1, ...summary.months.map(total));
  const { pets: archivedPets, owners: archivedOwners } = summary.archivedTotals;
  const yearPageCount = Math.max(1, Math.ceil(summary.byYear.length / DEFAULT_PAGE_SIZE));
  const currentYearPage = Math.min(yearPage, yearPageCount);
  const years = summary.byYear.slice(
    (currentYearPage - 1) * DEFAULT_PAGE_SIZE,
    currentYearPage * DEFAULT_PAGE_SIZE,
  );

  return (
    <section
      aria-labelledby="registrations"
      data-testid="registrations"
      className="border-border-base bg-surface-raised min-w-0 rounded-2xl border p-5 lg:col-span-2 xl:col-span-12"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="registrations" className="text-[1.0625rem] font-semibold tracking-tight">
          Registrations in {summary.year}
        </h2>
        <nav aria-label="Choose a year" className="flex flex-wrap gap-1.5">
          {summary.years.map((year) => (
            <Link
              key={year}
              href={`/?year=${year}`}
              aria-current={year === summary.year ? "page" : undefined}
              scroll={false}
              className={`rounded-lg border px-3 py-1.5 text-sm font-medium tabular-nums transition-colors ${
                year === summary.year
                  ? "border-primary bg-primary-solid text-primary-fg"
                  : "border-border-base text-text-muted hover:bg-surface-sunken hover:text-text"
              }`}
            >
              {year}
            </Link>
          ))}
        </nav>
      </div>

      <p className="text-text-muted mt-1.5 text-sm" data-testid="archived-totals">
        Archived to date: <strong className="text-text tabular-nums">{archivedPets}</strong>{" "}
        {archivedPets === 1 ? "pet" : "pets"} and{" "}
        <strong className="text-text tabular-nums">{archivedOwners}</strong>{" "}
        {archivedOwners === 1 ? "owner" : "owners"}. They stay counted in the month they were
        registered, in their own columns.
      </p>

      {/* Focusable, so the table can be scrolled sideways from the keyboard on a phone. */}
      <div
        className="relative mt-3 overflow-x-auto [contain:inline-size]"
        tabIndex={0}
        role="region"
        aria-label={`Registrations by month, ${summary.year}`}
      >
        <table className="w-full min-w-[36rem] text-sm" data-testid="registrations-by-month">
          <caption className="sr-only">
            Pets and owners registered each month of {summary.year}
          </caption>
          <Head first="Month" />
          <tbody className="divide-border-base divide-y">
            {summary.months.map((m) => (
              <tr key={m.month}>
                <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                  <span className="flex items-center gap-3">
                    <span className="w-24 shrink-0">{MONTH_NAMES[m.month - 1]}</span>
                    <span
                      aria-hidden="true"
                      className="bg-surface-sunken hidden h-1.5 flex-1 overflow-hidden rounded-full sm:block"
                    >
                      <span
                        className="bg-primary-solid block h-full rounded-full"
                        style={{ width: `${(total(m) / busiest) * 100}%` }}
                      />
                    </span>
                  </span>
                </th>
                <TallyCells tally={m} />
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-border-strong border-t font-semibold">
              <th scope="row" className="py-2.5 pr-3 text-left">
                Total {summary.year}
              </th>
              <TallyCells tally={yearTotals} />
            </tr>
          </tfoot>
        </table>
      </div>

      <h3 className="mt-6 text-sm font-semibold">By year</h3>
      <div
        className="relative mt-1 overflow-x-auto [contain:inline-size]"
        tabIndex={0}
        role="region"
        aria-label="Registrations by year"
      >
        <table className="w-full min-w-[36rem] text-sm" data-testid="registrations-by-year">
          <caption className="sr-only">Pets and owners registered each year</caption>
          <Head first="Year" />
          <tbody className="divide-border-base divide-y">
            {summary.byYear.length === 0 ? (
              <tr>
                <td colSpan={5} className="text-text-muted py-6 text-center">
                  Nothing registered yet.
                </td>
              </tr>
            ) : (
              years.map((y) => (
                <tr key={y.year}>
                  <th scope="row" className="py-2.5 pr-3 text-left font-medium tabular-nums">
                    {y.year}
                  </th>
                  <TallyCells tally={y} />
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <ClientPagination
        page={currentYearPage}
        total={summary.byYear.length}
        noun="registration years"
        onPage={setYearPage}
      />
    </section>
  );
}
