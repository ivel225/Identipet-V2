"use client";

import { DEFAULT_PAGE_SIZE, formatPageRange, getPageItems } from "@identipet/domain";

/** Numbered controls for a list whose current page is held by its client view. */
export function ClientPagination({
  page,
  total,
  pageSize = DEFAULT_PAGE_SIZE,
  noun,
  onPage,
}: {
  page: number;
  total: number;
  pageSize?: number;
  noun: string;
  onPage: (page: number) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  const control =
    "border-border-strong bg-surface-raised hover:bg-surface-sunken inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-3 py-2 text-sm";

  return (
    <nav
      aria-label={`${noun} pages`}
      className="mt-3 flex flex-wrap items-center justify-between gap-3"
    >
      <p aria-live="polite" className="text-text-subtle text-xs">
        {formatPageRange(page, pageSize, total)} {noun}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-label="Previous page"
          disabled={page <= 1}
          className={control}
          onClick={() => onPage(Math.max(1, page - 1))}
        >
          ‹
        </button>
        {getPageItems(page, pageCount).map((item, index) =>
          item === "ellipsis" ? (
            <span key={`ellipsis-${index}`} aria-hidden="true" className="px-1">
              …
            </span>
          ) : (
            <button
              key={item}
              type="button"
              aria-label={item === page ? `Page ${item}, current page` : `Page ${item}`}
              aria-current={item === page ? "page" : undefined}
              className={`${control} ${item === page ? "border-primary bg-primary-soft text-primary font-semibold" : ""}`}
              onClick={() => onPage(item)}
            >
              {item}
            </button>
          ),
        )}
        <button
          type="button"
          aria-label="Next page"
          disabled={page >= pageCount}
          className={control}
          onClick={() => onPage(Math.min(pageCount, page + 1))}
        >
          ›
        </button>
      </div>
    </nav>
  );
}
