import Link from "next/link";
import type { Page } from "@/lib/data/repository.types";

/**
 * Paging through a register.
 *
 * Links, not buttons, and no client JavaScript. Every route here is a Server
 * Component, so a page number is a URL — which means the browser's back button
 * works, a page can be bookmarked or read aloud over a phone, and the control
 * still works on a device where the script has not loaded. A register a clerk
 * navigates by tapping a `<button>` that calls `router.push` would lose all
 * three for nothing.
 *
 * ## Why previous/next rather than numbered pages
 *
 * Thirty numbered links is a wall of numbers nobody reads, and on a phone it
 * wraps into a block bigger than the records above it. The count sentence is
 * what actually orients somebody — "51–100 of 1,513" answers "am I near the
 * end" better than a highlighted 2 does — and first/last cover the two jumps
 * people genuinely make.
 */

/** The query string for a page, keeping whatever filters are already applied. */
function hrefFor(base: string, params: Record<string, string | undefined>, page: number): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  // Page one is the bare URL. A `?page=1` in a shared link is noise, and it
  // makes two URLs for one screen.
  if (page > 1) search.set("page", String(page));

  const query = search.toString();
  return query ? `${base}?${query}` : base;
}

function Step({
  href,
  children,
  label,
  disabled,
}: {
  href: string;
  children: React.ReactNode;
  label: string;
  disabled: boolean;
}) {
  /*
    A disabled step is a span, not a link with `aria-disabled`.

    There is nowhere for it to go, and a focusable control that does nothing
    when activated is worse than one that is not there — somebody tabbing
    through has to try it to find out. The space it occupies is kept so the
    row does not shift as you page.

    ## Not faded

    The first version of this wore `opacity-40`, which is the gray-on-gray
    anti-pattern and axe said so: 1.74:1 against the page, where 4.5 is the
    floor. Fading text is the easy way to say "inactive" and it says it by
    making the text hard to read, which is a poor trade for anyone and a
    barrier for some.

    So the state is carried by the BORDER and the ground instead — a sunken,
    flat step against raised, bordered live ones — and the label keeps a
    declared, checked text colour. `pnpm check:contrast` covers the pair;
    the axe suite covers what actually renders, and it was the one that
    caught this.
  */
  if (disabled) {
    return (
      <span
        aria-hidden="true"
        className="border-border-base bg-surface-sunken text-text-subtle min-h-11 min-w-11 rounded-lg border px-3 py-2 text-center text-sm"
      >
        {children}
      </span>
    );
  }

  return (
    <Link
      href={href}
      aria-label={label}
      className="border-border-strong bg-surface-raised hover:bg-surface-sunken hover:text-primary min-h-11 min-w-11 rounded-lg border px-3 py-2 text-center text-sm transition-colors duration-150"
    >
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
}: {
  page: Page<T>;
  /** The route this control lives on, e.g. `/owners`. */
  base: string;
  /** Filters to carry into every page link — the search box and status. */
  params: Record<string, string | undefined>;
  /** Singular and plural, for the count sentence. */
  noun: { one: string; many: string };
  /**
   * The search term, if one is applied.
   *
   * Named in the sentence — "1 owner matching “Villanueva”" — because a count
   * on its own cannot tell somebody whether their search took effect. A
   * register that happens to hold one household reads identically to a search
   * that found one, and the difference matters when the next thing you do is
   * register a duplicate.
   */
  matching?: string;
}) {
  const { total, pageCount, pageSize, rows } = page;

  const first = total === 0 ? 0 : (page.page - 1) * pageSize + 1;
  const last = first === 0 ? 0 : first + rows.length - 1;

  /*
    The count sentence renders even when there is only one page, because it is
    the answer to "how many households are there" and that question does not
    stop being asked at fifty-one. The STEPS are what disappear.

    `aria-live="polite"` so a screen reader hears the new range after a page
    change; the previous markup announced the same thing for a filtered list
    and this keeps that behaviour rather than inventing a second convention.
  */
  const counted =
    (total === 1 ? `1 ${noun.one}` : `${total.toLocaleString()} ${noun.many}`) +
    (matching ? ` matching “${matching}”` : "");

  return (
    <nav
      aria-label={`${noun.many} pages`}
      className="mt-4 flex flex-wrap items-center justify-between gap-3"
    >
      <p aria-live="polite" className="text-text-subtle text-xs">
        {pageCount > 1
          ? `${first.toLocaleString()}–${last.toLocaleString()} of ${counted}`
          : counted}
      </p>

      {pageCount > 1 ? (
        <div className="flex items-center gap-2">
          <Step href={hrefFor(base, params, 1)} label="First page" disabled={page.page === 1}>
            «
          </Step>
          <Step
            href={hrefFor(base, params, page.page - 1)}
            label="Previous page"
            disabled={page.page === 1}
          >
            Previous
          </Step>
          <span className="text-text-muted px-1 text-xs whitespace-nowrap">
            Page {page.page.toLocaleString()} of {pageCount.toLocaleString()}
          </span>
          <Step
            href={hrefFor(base, params, page.page + 1)}
            label="Next page"
            disabled={page.page === pageCount}
          >
            Next
          </Step>
          <Step
            href={hrefFor(base, params, pageCount)}
            label="Last page"
            disabled={page.page === pageCount}
          >
            »
          </Step>
        </div>
      ) : null}
    </nav>
  );
}
