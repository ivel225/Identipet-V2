import type { PageMeta } from "@identipet/domain";
import { sliceOfflinePage, type OfflineBrowsePage } from "./list-source";

/**
 * The page a list shows, from what the server sent for the page asked.
 *
 * A server that pages sends one page of rows and its `PageMeta`: those rows ARE
 * the page, and its numbers are the list's numbers. A server that predates
 * paging sends the whole list and no numbers: the phone then cuts the page
 * itself, so a newer phone still works against an older office server.
 */
export function serverPageOf<T>(
  rows: readonly T[],
  meta: PageMeta | null | undefined,
  requestedPage: number,
): OfflineBrowsePage<T> {
  if (meta && Number.isFinite(meta.total) && Number.isFinite(meta.pageCount)) {
    return {
      rows: [...rows],
      total: meta.total,
      page: Math.max(1, meta.page),
      pageCount: Math.max(1, meta.pageCount),
    };
  }
  return sliceOfflinePage(rows, requestedPage);
}

/** The paging numbers in a reply, or nothing when the server did not send them. */
export function pageMetaIn(body: Partial<PageMeta> | null | undefined): PageMeta | undefined {
  if (
    !body ||
    typeof body.total !== "number" ||
    typeof body.page !== "number" ||
    typeof body.pageSize !== "number" ||
    typeof body.pageCount !== "number"
  ) {
    return undefined;
  }
  return { total: body.total, page: body.page, pageSize: body.pageSize, pageCount: body.pageCount };
}
