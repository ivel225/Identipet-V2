import { DEFAULT_PAGE_SIZE } from "@identipet/domain";

/**
 * Which list Pets and Owners show: the server's page, or the phone's saved
 * copy of the register (offline-register.ts).
 *
 * With no signal the saved copy wins even over a page that was already open,
 * because that page is one stale page of results while the saved copy is the
 * whole register. The open page stays only when nothing is saved yet, so the
 * screen is never emptied for nothing.
 */
export function showSavedList(offline: boolean, savedCount: number, loadedCount: number): boolean {
  return offline && (savedCount > 0 || loadedCount === 0);
}

/**
 * Rows per page on every phone list, online or off: the one shared default
 * (`DEFAULT_PAGE_SIZE` in @identipet/domain), so a page offline holds the same
 * rows as the console's page and the server's. Never mount thousands of views.
 */
export const OFFLINE_PAGE_SIZE = DEFAULT_PAGE_SIZE;

export interface OfflineBrowsePage<T> {
  rows: T[];
  total: number;
  page: number;
  pageCount: number;
}

export function sliceOfflinePage<T>(
  rows: readonly T[],
  requestedPage: number,
  pageSize = OFFLINE_PAGE_SIZE,
): OfflineBrowsePage<T> {
  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.trunc(requestedPage) || 1), pageCount);
  const start = (page - 1) * pageSize;
  return {
    rows: rows.slice(start, start + pageSize),
    total,
    page,
    pageCount,
  };
}

/** A row of an offline list: captured on this phone, or a saved copy. */
export type PhoneOrSaved<P, S> = { source: "phone"; row: P } | { source: "saved"; row: S };

/**
 * One offline page over the records captured on this phone (waiting to sync)
 * and the saved copy of the register, counted together.
 *
 * Waiting records come first so they are never pushed off page 1, and they
 * count in the total and the page numbers: a list that says "40 saved" while
 * showing 43 rows is one nobody trusts.
 */
export function pageWithPhoneRecords<P, S>(
  phone: readonly P[],
  saved: readonly S[],
  requestedPage: number,
  pageSize = OFFLINE_PAGE_SIZE,
): OfflineBrowsePage<PhoneOrSaved<P, S>> {
  const all: PhoneOrSaved<P, S>[] = [
    ...phone.map((row) => ({ source: "phone" as const, row })),
    ...saved.map((row) => ({ source: "saved" as const, row })),
  ];
  return sliceOfflinePage(all, requestedPage, pageSize);
}

/**
 * "Showing 41–60 of 183" under a page the server sent.
 *
 * Worked out from the page itself rather than from a page size the phone
 * assumes, so the line stays right whatever size the server pages at.
 */
export function serverPageRange(
  page: number,
  pageCount: number,
  rowsOnPage: number,
  total: number,
): string {
  if (rowsOnPage <= 0 || total <= 0) return `Showing 0–0 of ${Math.max(0, total).toLocaleString()}`;
  let first: number;
  let last: number;
  if (page >= pageCount) {
    last = total;
    first = Math.max(1, total - rowsOnPage + 1);
  } else {
    first = (page - 1) * rowsOnPage + 1;
    last = Math.min(total, first + rowsOnPage - 1);
  }
  return `Showing ${first.toLocaleString()}–${last.toLocaleString()} of ${total.toLocaleString()}`;
}

/** A list's search, filters and page. */
export interface ListView<F> {
  query: string;
  filters: F;
  page: number;
}

/** A new search or filter starts again at page 1; anything else keeps the page. */
export function changeListView<F>(
  view: ListView<F>,
  change: { query?: string; filters?: F },
): ListView<F> {
  const query = change.query ?? view.query;
  const filters = change.filters ?? view.filters;
  const changed = query !== view.query || JSON.stringify(filters) !== JSON.stringify(view.filters);
  return { query, filters, page: changed ? 1 : view.page };
}

/**
 * For lists paged on the phone: the page after the list's key (its filters)
 * moved from `previous` to `next`. Unchanged keys keep the page, so mounting
 * the list again does not throw the reader back to page 1.
 */
export function pageAfterReset(previous: string, next: string, page: number): number {
  return previous === next ? page : 1;
}

/*
  Where each list was, for this run of the app only. Opening a record unmounts
  the list under it, so without this Back always landed on page 1 with the
  search cleared. Kept in memory, never on disk, keyed by account and list, and
  dropped on sign-out: a search box can hold a name.
*/
const views = new Map<string, ListView<unknown>>();

export function recallListView<F>(key: string, initial: ListView<F>): ListView<F> {
  return (views.get(key) as ListView<F> | undefined) ?? initial;
}

export function rememberListView<F>(key: string, view: ListView<F>): void {
  views.set(key, view as ListView<unknown>);
}

export function forgetListViews(): void {
  views.clear();
}
