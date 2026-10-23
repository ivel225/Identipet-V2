import { LiveSearchInput } from "@/components/ui/live-search-input";
import Link from "next/link";
import { Suspense } from "react";
import { ButtonLink, Card, PageHeader, RegistrationBadge } from "@/components/ui/primitives";
import { EmptyState, ListSkeleton, NoResultsState } from "@/components/ui/states";
import { ChevronRightMark } from "@/components/ui/icons";
import { listOwnersPage } from "@/lib/data/repository";
import { MissingInfo } from "@/components/ui/missing-info";
import { missingOwnerInfo } from "@identipet/domain";
import { getViewer } from "@/lib/session/viewer";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import { Pagination } from "@/components/ui/pagination";
import { AnnounceResults, ResultStatus } from "@/components/ui/result-announcer";
import { matchSentence } from "@/components/ui/result-sentence";

const STATUS_ID = "owner-search-status";

/** Same filter, same reason as pets/page.tsx — see the note there. */
export const metadata = { title: "Owners" };

/**
 * The part of this page that waits on data. See pets/page.tsx for why this is
 * split out — in short, every route here is `force-dynamic`, so without a
 * Suspense boundary a tap shows the previous page until the whole payload
 * lands, and looks like nothing happened.
 *
 * Owner search is also the slowest read in the application: duplicate
 * detection runs a trigram comparison against every household on this path,
 * which `performance.spec.ts` budgets and expects to be the first thing to
 * become quadratic. This is the page where the skeleton earns its keep.
 */
async function OwnerResults({
  query,
  page,
  pageSize,
}: {
  query?: string;
  page?: number;
  pageSize?: number;
}) {
  const result = await listOwnersPage({ search: query }, { page, pageSize });
  const owners = result.rows;
  // Said only for a search: the bare register on arrival needs no announcing.
  const announce = query ? (
    <AnnounceResults
      target={STATUS_ID}
      message={matchSentence(result.total, "household", "households", query)}
    />
  ) : null;

  if (result.total === 0) {
    return query ? (
      <>
        {announce}
        <NoResultsState query={query} />
      </>
    ) : (
      <EmptyState
        title="No owners registered yet"
        description="Registered households will appear here once staff or field personnel add them."
      />
    );
  }

  return (
    <>
      {announce}
      {/*
        One container, rules between the records — not one card each.

        A register of households is a single list, and boxing every row said
        the opposite: six equally-weighted objects floating apart. Rules carry
        the same separation at a fraction of the visual weight, and the eye can
        run down the column of names instead of stepping over six borders to do
        it.
      */}
      <Card className="!p-0" elevation="resting">
        <ul data-testid="register-list" className="divide-border-base divide-y">
          {owners.map((owner) => (
            <li key={owner.id}>
              <Link
                href={`/owners/${owner.id}`}
                className="group hover:bg-surface-sunken flex items-center gap-4 px-4 py-3.5 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="group-hover:text-primary font-medium transition-colors">
                      {owner.fullName}
                    </span>
                    <RegistrationBadge status={owner.registrationStatus} />
                    <MissingInfo items={missingOwnerInfo(owner)} />
                  </div>
                  <p className="text-text-muted mt-1 truncate text-sm">
                    {[owner.addressLine, owner.barangayName].filter(Boolean).join(", ") ||
                      "No address on file"}
                  </p>
                </div>
                <ChevronRightMark
                  size={16}
                  className="text-text-subtle group-hover:text-primary shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5"
                />
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      {/*
        The count moved BELOW the list and into the pagination control.

        It used to sit above as "6 owners", which was the whole register when
        the whole register fit on one screen. It cannot say that any more, and
        two places reporting a total is two places to get it wrong — so the
        control that knows which page this is is the one that says how many
        there are.
      */}
      <Pagination
        page={result}
        base="/owners"
        params={{ q: query, pageSize: pageSize ? String(pageSize) : undefined }}
        noun={{ one: "owner", many: "owners" }}
        matching={query}
      />
    </>
  );
}

export default async function OwnersPage({ searchParams }: PageProps<"/owners">) {
  /*
    Nobody signed in: render nothing and let the layout's redirect answer.
    Next renders a page alongside its layout, not after it, so without this the
    list below still queried the register for a signed-out request — refused by
    RLS, and logged as a server error on every such visit.
  */
  if (!(await getViewer())) return null;

  const params = await searchParams;
  const rawQuery = params.q;
  const query = typeof rawQuery === "string" ? rawQuery : undefined;
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);

  return (
    <>
      <PageHeader
        title="Owners"
        description="Registered households in the pilot area."
        actions={<ButtonLink href="/owners/new">Register owner</ButtonLink>}
      />

      {/*
        On a phone the search box takes a row of its own and the filter and
        button share the next one. Side by side at 390px the box shrank to
        "Search by name," and could not show what was typed in it.
      */}
      <form role="search" className="mb-4 flex flex-wrap gap-2 sm:flex-nowrap">
        <label htmlFor="owner-search" className="sr-only">
          Search owners by name, contact number or address
        </label>
        <LiveSearchInput
          id="owner-search"
          name="q"
          type="search"
          defaultValue={query ?? ""}
          placeholder="Search by name, number or address"
          className="border-border-strong bg-surface-raised min-h-11 min-w-0 basis-full rounded-lg border px-3 py-2 text-sm sm:flex-1 sm:basis-auto"
        />
        <button
          type="submit"
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover min-h-11 shrink-0 rounded-lg px-4 py-2 text-sm font-medium"
        >
          Search
        </button>
      </form>
      <ResultStatus id={STATUS_ID} />

      {/*
        Keyed on the query, so a new search re-suspends and shows the skeleton.
        Without the key React keeps the previous results on screen for the whole
        of the next fetch, which reads as a search that ignored you.

        The page number is part of the key for the same reason: paging is a
        fetch, and leaving the previous fifty households on screen while it runs
        reads as a Next button that did nothing.
      */}
      <Suspense key={`${query ?? ""}|${page ?? 1}`} fallback={<ListSkeleton />}>
        <OwnerResults query={query} page={page} pageSize={pageSize} />
      </Suspense>
    </>
  );
}
