import { RegisterFilterForm } from "@/components/ui/register-filter-form";
import {
  hasRegisterFilters,
  parseRegisterFilters,
  registerFilterParams,
  type RegisterFilters,
} from "@/lib/data/register-filters";
import Link from "next/link";
import { Suspense } from "react";
import { ButtonLink, Card, PageHeader, RegistrationBadge } from "@/components/ui/primitives";
import { EmptyState, ListSkeleton, NoResultsState } from "@/components/ui/states";
import { ChevronRightMark } from "@/components/ui/icons";
import { listBarangays, listOwnersPage } from "@/lib/data/repository";
import { MissingInfo } from "@/components/ui/missing-info";
import { can, missingOwnerInfo } from "@identipet/domain";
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
  filters,
  page,
  pageSize,
}: {
  filters: RegisterFilters;
  page?: number;
  pageSize?: number;
}) {
  const { query, barangayId, status } = filters;
  const result = await listOwnersPage({ search: query, barangayId, status }, { page, pageSize });
  const owners = result.rows;
  const returnParams = new URLSearchParams();
  for (const [key, value] of Object.entries(registerFilterParams(filters, pageSize))) {
    if (value) returnParams.set(key, value);
  }
  if (result.page > 1) returnParams.set("page", String(result.page));
  const returnTo = `/owners?${returnParams.toString()}`;
  // Said only for a search: the bare register on arrival needs no announcing.
  const announce = query ? (
    <AnnounceResults
      target={STATUS_ID}
      message={matchSentence(result.total, "household", "households", query)}
    />
  ) : null;

  if (result.total === 0) {
    return hasRegisterFilters(filters) ? (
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
                href={`/owners/${owner.id}?returnTo=${encodeURIComponent(returnTo)}`}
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
        params={registerFilterParams(filters, pageSize)}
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
  const viewer = await getViewer();
  if (!viewer) return null;

  const [params, barangays] = await Promise.all([searchParams, listBarangays()]);
  const filters = parseRegisterFilters(params, barangays);
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);

  return (
    <>
      <PageHeader
        title="Owners"
        description="Registered households in the pilot area."
        actions={
          can(viewer, "register_records") ? (
            <ButtonLink href="/owners/new">Register owner</ButtonLink>
          ) : null
        }
      />

      <RegisterFilterForm
        kind="owners"
        filters={filters}
        barangays={barangays}
        pageSize={pageSize}
      />
      <ResultStatus id={STATUS_ID} />

      {/*
        Keyed on the query, so a new search re-suspends and shows the skeleton.
        Without the key React keeps the previous results on screen for the whole
        of the next fetch, which reads as a search that ignored you.

        The page number is part of the key for the same reason: paging is a
        fetch, and leaving the previous fifty households on screen while it runs
        reads as a Next button that did nothing.
      */}
      <Suspense key={JSON.stringify([filters, page, pageSize])} fallback={<ListSkeleton />}>
        <OwnerResults filters={filters} page={page} pageSize={pageSize} />
      </Suspense>
    </>
  );
}
