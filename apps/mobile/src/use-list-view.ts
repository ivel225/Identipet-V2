import { useCallback, useEffect, useState } from "react";
import {
  changeListView,
  forgetListViews,
  pageAfterReset,
  recallListView,
  rememberListView,
  sliceOfflinePage,
  type ListView,
  type OfflineBrowsePage,
} from "./list-source";
import { useSession } from "./use-session";

/*
  Every list remembers where it was for the signed-in account (list-source.ts).
  A different account, or none, drops what the last one left behind.
*/
let rememberedFor: string | null = null;

function useMemoryKey(list: string | undefined): string | null {
  const { scope } = useSession();
  const account = scope ? `${scope.deployment}|${scope.profileId}` : null;
  if (account !== rememberedFor) {
    forgetListViews();
    rememberedFor = account;
  }
  return list && account ? `${account}:${list}` : null;
}

/**
 * A list's search box, filters and page, kept across Back from a record.
 *
 * Typing or changing a filter starts again at page 1; opening a record and
 * coming back does not. Server lists pass `page` to the server.
 */
export function useListView<F>(list: string, initialFilters: F) {
  const key = useMemoryKey(list);
  const [view, setView] = useState<ListView<F>>(() => {
    const initial = { query: "", filters: initialFilters, page: 1 };
    return key ? recallListView(key, initial) : initial;
  });

  useEffect(() => {
    if (key) rememberListView(key, view);
  }, [key, view]);

  const setQuery = useCallback(
    (query: string) => setView((current) => changeListView(current, { query })),
    [],
  );
  const setFilters = useCallback(
    (filters: F | ((current: F) => F)) =>
      setView((current) =>
        changeListView(current, {
          filters:
            typeof filters === "function"
              ? (filters as (current: F) => F)(current.filters)
              : filters,
        }),
      ),
    [],
  );
  const setPage = useCallback((page: number) => setView((current) => ({ ...current, page })), []);

  return {
    query: view.query,
    filters: view.filters,
    page: view.page,
    setQuery,
    setFilters,
    setPage,
  };
}

/**
 * One page of rows the phone already holds, numbered like every other list.
 *
 * `resetKey` names the filters the rows were chosen by: when it changes the
 * list starts again at page 1. With `list`, the page also survives Back.
 */
export function useLocalPage<T>(
  rows: readonly T[],
  resetKey = "",
  list?: string,
): OfflineBrowsePage<T> & { setPage: (page: number) => void } {
  const key = useMemoryKey(list);
  const [state, setState] = useState<ListView<string>>(() => {
    const initial = { query: "", filters: resetKey, page: 1 };
    return key ? recallListView(key, initial) : initial;
  });
  const page = pageAfterReset(state.filters, resetKey, state.page);

  useEffect(() => {
    if (key) rememberListView(key, { query: "", filters: resetKey, page });
  }, [key, resetKey, page]);

  const setPage = useCallback(
    (next: number) => setState({ query: "", filters: resetKey, page: next }),
    [resetKey],
  );

  return { ...sliceOfflinePage(rows, page), setPage };
}
