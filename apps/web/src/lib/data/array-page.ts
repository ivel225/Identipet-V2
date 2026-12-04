import { resolvePage, toPage } from "./page-request";
import type { Page, PageRequest } from "./repository.types";

/** Slice a server-owned collection before rendering it into the response. */
export function pageArray<T>(rows: readonly T[], request: PageRequest = {}): Page<T> {
  const resolved = resolvePage(request, rows.length);
  return toPage(
    rows.slice(resolved.from, resolved.from + resolved.pageSize),
    rows.length,
    resolved,
  );
}
