/** The page size shared by the web console and the field app. */
export const DEFAULT_PAGE_SIZE = 20;

/** Maximum number of database-backed choices returned by suggestion pickers. */
export const SUGGESTION_LIMIT = 10;

/** How long suggestion pickers wait after the last keystroke before searching, on web and phone. */
export const SUGGESTION_DELAY_MS = 250;

/** Upper bound for any server-paged API or page request. */
export const MAX_PAGE_SIZE = 200;

/** Pagination metadata returned alongside a paged list slice. */
export interface PageMeta {
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

export interface PageBoundsRequest {
  page?: number;
  pageSize?: number;
}

export interface PageBounds extends PageMeta {
  from: number;
  to: number;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

/** Clamp a 1-based page and pageSize against the matching total row count. */
export function resolvePageBounds(
  request: PageBoundsRequest | undefined,
  total: number,
): PageBounds {
  const safeTotal = Math.max(0, Math.trunc(total) || 0);
  const pageSize = clampInt(request?.pageSize, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  const pageCount = Math.max(1, Math.ceil(safeTotal / pageSize));
  const page = clampInt(request?.page, 1, 1, pageCount);
  const from = (page - 1) * pageSize;
  return { total: safeTotal, page, pageSize, pageCount, from, to: from + pageSize - 1 };
}

export type PageItem = number | "ellipsis";

/**
 * Build a compact 1-based page sequence with stable first/last links and one
 * neighbouring page on either side of the current page.
 */
export function getPageItems(page: number, pageCount: number, siblings = 1): PageItem[] {
  const count = Math.max(1, Math.trunc(pageCount) || 1);
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), count);
  const nearby = Math.max(0, Math.trunc(siblings) || 0);

  if (count <= nearby * 2 + 5) {
    return Array.from({ length: count }, (_, index) => index + 1);
  }

  const firstWindowEnd = Math.min(count - 1, nearby + 1);
  if (current <= firstWindowEnd) {
    return [
      ...Array.from({ length: firstWindowEnd + 1 }, (_, index) => index + 1),
      "ellipsis",
      count,
    ];
  }

  const lastWindowStart = Math.max(2, count - nearby - 1);
  if (current >= lastWindowStart) {
    return [
      1,
      "ellipsis",
      ...Array.from({ length: count - lastWindowStart + 1 }, (_, index) => lastWindowStart + index),
    ];
  }

  return [
    1,
    "ellipsis",
    ...Array.from({ length: nearby * 2 + 1 }, (_, index) => current - nearby + index),
    "ellipsis",
    count,
  ];
}

/** A human-readable 1-based range for a page of server or local rows. */
export function formatPageRange(page: number, pageSize: number, total: number): string {
  const count = Math.max(0, Math.trunc(total) || 0);
  const size = Math.max(1, Math.trunc(pageSize) || DEFAULT_PAGE_SIZE);
  const pageCount = Math.max(1, Math.ceil(count / size));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pageCount);
  const first = count === 0 ? 0 : (current - 1) * size + 1;
  const last = Math.min(count, current * size);
  return `Showing ${first.toLocaleString()}–${last.toLocaleString()} of ${count.toLocaleString()}`;
}
