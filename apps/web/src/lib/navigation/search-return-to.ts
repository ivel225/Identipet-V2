export const SEARCH_RESULTS_PAGE_SIZE = 5;

export interface SearchPagePosition {
  page: number;
  pageCount: number;
}

function clampedPage(position: SearchPagePosition): number {
  const pageCount = Math.max(1, Math.trunc(position.pageCount));
  return Math.min(pageCount, Math.max(1, Math.trunc(position.page)));
}

export function buildSearchReturnTo(
  query: string,
  pages: { owners: SearchPagePosition; pets: SearchPagePosition; tags: SearchPagePosition },
): string {
  const params = new URLSearchParams({ q: query });
  const pageParams = [
    ["ownersPage", pages.owners],
    ["petsPage", pages.pets],
    ["tagsPage", pages.tags],
  ] as const;

  for (const [key, position] of pageParams) {
    const page = clampedPage(position);
    if (page > 1) params.set(key, String(page));
  }

  return `/search?${params.toString()}`;
}
