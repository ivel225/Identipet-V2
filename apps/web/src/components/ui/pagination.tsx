import Link from "next/link";
import { formatPageRange, getPageItems } from "@identipet/domain";
import type { Page } from "@/lib/data/repository.types";

/** Keep filters and the current page in ordinary, bookmarkable URLs. */
function hrefFor(
  base: string,
  params: Record<string, string | undefined>,
  page: number,
  pageParamName: string,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  if (page > 1) search.set(pageParamName, String(page));
  const query = search.toString();
  return query ? `${base}?${query}` : base;
}

function PageLink({
  href,
  children,
  label,
  disabled = false,
}: {
  href: string;
  children: React.ReactNode;
  label: string;
  disabled?: boolean;
}) {
  const className =
    "border-border-strong bg-surface-raised hover:bg-surface-sunken hover:text-primary inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-3 py-2 text-center text-sm transition-colors duration-150";
  return disabled ? (
    <span
      aria-hidden="true"
      className={`${className} border-border-base bg-surface-sunken text-text-subtle`}
    >
      {children}
    </span>
  ) : (
    <Link href={href} aria-label={label} className={className}>
      {children}
    </Link>
  );
}

export function Pagination<T>({
  page,
  base,
  params,
  noun,
  matching,
  pageParamName = "page",
}: {
  page: Page<T>;
  /** Route for this list, e.g. `/owners`. */
  base: string;
  /** Active filters to carry into each page link. */
  params: Record<string, string | undefined>;
  noun: { one: string; many: string };
  matching?: string;
  /** Override when a page contains multiple independently paged lists. */
  pageParamName?: string;
}) {
  const { total, pageCount, pageSize } = page;
  const range = formatPageRange(page.page, pageSize, total);
  const countText = `${range} ${total === 1 ? noun.one : noun.many}${matching ? ` matching “${matching}”` : ""}`;

  return (
    <nav
      aria-label={`${noun.many} pages`}
      className="mt-4 flex flex-wrap items-center justify-between gap-3"
    >
      <p aria-live="polite" className="text-text-subtle text-xs">
        {countText}
      </p>

      {pageCount > 1 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <PageLink
            href={hrefFor(base, params, page.page - 1, pageParamName)}
            label="Previous page"
            disabled={page.page === 1}
          >
            ‹
          </PageLink>
          {getPageItems(page.page, pageCount).map((item, index) =>
            item === "ellipsis" ? (
              <span key={`ellipsis-${index}`} aria-hidden="true" className="px-1 text-sm">
                …
              </span>
            ) : item === page.page ? (
              <span
                key={item}
                aria-current="page"
                aria-label={`Page ${item}, current page`}
                className="border-primary bg-primary-soft text-primary inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-3 py-2 text-center text-sm font-semibold"
              >
                {item}
              </span>
            ) : (
              <PageLink
                key={item}
                href={hrefFor(base, params, item, pageParamName)}
                label={`Page ${item}`}
              >
                {item}
              </PageLink>
            ),
          )}
          <PageLink
            href={hrefFor(base, params, page.page + 1, pageParamName)}
            label="Next page"
            disabled={page.page === pageCount}
          >
            ›
          </PageLink>
        </div>
      ) : null}
    </nav>
  );
}
