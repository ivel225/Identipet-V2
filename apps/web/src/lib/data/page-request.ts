import type { Page, PageRequest } from "./repository.types";
import { DEFAULT_PAGE_SIZE as SHARED_DEFAULT_PAGE_SIZE } from "@identipet/domain";

/**
 * Turning a page request into a row window, once.
 *
 * Both backends answer the same paging questions and would otherwise answer
 * them separately — which is the drift this project keeps finding. The
 * arithmetic is small and every part of it has a wrong version that looks
 * right: a 1-based page used as a 0-based offset skips the first page, a
 * `pageCount` of zero makes an empty register "page 1 of 0", and an
 * unclamped page number turns a stale bookmark into an error or an
 * unbounded `OFFSET`.
 *
 * A plain module, not `server-only`, so the arithmetic can be unit-tested
 * without a database behind it.
 */

/**
 * Rows per page.
 *
 * Kept as a compatibility export; the single default lives in the shared
 * domain package so web and mobile use the same page size.
 */
export const DEFAULT_PAGE_SIZE = SHARED_DEFAULT_PAGE_SIZE;

/** The largest page a caller may ask for, so a URL cannot request the lot. */
export const MAX_PAGE_SIZE = 200;

export interface ResolvedPage {
  /** 1-based, clamped into range. */
  page: number;
  pageSize: number;
  pageCount: number;
  /** 0-based row offset, for `range()` and `slice()`. */
  from: number;
  /** Inclusive end row, as `range()` wants it. */
  to: number;
}

/** A whole number within bounds, or the fallback. */
function bounded(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

/**
 * Where a page sits, given how many rows the filters matched.
 *
 * @param total how many rows match; 0 is legitimate and gives page 1 of 1.
 *
 * The page is clamped AFTER the count is known, which is the whole reason this
 * takes the total: a bookmark pointing at page nine of a register that now has
 * three pages should show the last page rather than an empty screen that looks
 * like the records are gone.
 */
export function resolvePage(request: PageRequest | undefined, total: number): ResolvedPage {
  const pageSize = bounded(request?.pageSize, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);

  // At least one page, so "page 1 of 1" is what an empty register says.
  const pageCount = Math.max(1, Math.ceil(Math.max(0, total) / pageSize));
  const page = bounded(request?.page, 1, 1, pageCount);
  const from = (page - 1) * pageSize;

  return { page, pageSize, pageCount, from, to: from + pageSize - 1 };
}

/** The page shape a screen reads, assembled from rows the backend already cut. */
export function toPage<T>(rows: T[], total: number, resolved: ResolvedPage): Page<T> {
  return {
    rows,
    total,
    page: resolved.page,
    pageSize: resolved.pageSize,
    pageCount: resolved.pageCount,
  };
}

/**
 * A page size from a URL.
 *
 * Exposed because a clerk working at a desk reasonably wants more than fifty
 * rows at a time and a phone reasonably wants fewer, and because it is the
 * only way to exercise the paging control against a register small enough to
 * be deterministic — the alternative was a test that registers fifty-one
 * households before it can press Next.
 *
 * Clamped by `resolvePage` to `MAX_PAGE_SIZE`, so a URL cannot ask for the
 * whole register and route around the cap this exists to respect.
 */
export function pageSizeParam(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return undefined;
  return parsed;
}

/**
 * A page number from a URL.
 *
 * `?page=` carries whatever somebody typed. Anything that is not a positive
 * whole number is treated as page one rather than refused, because a mangled
 * query string should not be an error page in front of the register.
 */
export function pageParam(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return undefined;
  return parsed;
}

/**
 * Extract pagination query params from an API request URL.
 *
 * `requested` is true only when a caller explicitly asked for paging (via one
 * of `pageKeys` or `pageSize`), allowing existing unpaged callers to stay
 * unaffected while paginated callers receive clamped 20-row slices by default.
 */
export function readPageQuery(
  params: URLSearchParams,
  ...pageKeys: string[]
): { requested: boolean; page?: number; pageSize?: number } {
  const keys = pageKeys.length > 0 ? pageKeys : ["page"];
  let rawPage: string | null = null;
  let hasPageKey = false;
  for (const key of keys) {
    if (params.has(key)) {
      hasPageKey = true;
      rawPage = params.get(key);
      break;
    }
  }
  const hasPageSize = params.has("pageSize");
  return {
    requested: hasPageKey || hasPageSize,
    page: pageParam(rawPage ?? undefined),
    pageSize: pageSizeParam(params.get("pageSize") ?? undefined),
  };
}
