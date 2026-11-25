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

/** Matches the server register's 25 rows per page so offline lists never mount thousands of views. */
export const OFFLINE_PAGE_SIZE = 25;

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
