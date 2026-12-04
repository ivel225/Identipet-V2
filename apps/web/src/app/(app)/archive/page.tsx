import Link from "next/link";
import { ArchiveRestoreButton } from "@/components/archive/archive-restore-button";
import { StockTagRestore } from "@/components/tags/stock-tag-restore";
import { Badge, Card, PageHeader, SectionLabel } from "@/components/ui/primitives";
import { EmptyState, PermissionDeniedState } from "@/components/ui/states";
import {
  getOwner,
  listArchivedOwners,
  listArchivedPets,
  listRemovedStockTags,
} from "@/lib/data/repository";
import { getViewer } from "@/lib/session/viewer";
import { can, pilotDateOf, type Owner } from "@identipet/domain";
import { pageArray } from "@/lib/data/array-page";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import { Pagination } from "@/components/ui/pagination";

export const metadata = { title: "Archive" };

function queryString(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * The archive: everything put away, with Restore.
 *
 * Nothing in IdentiPet is deleted. Owners and pets are archived, tags are
 * removed from storage by deactivating them — and each of those left its row in
 * place, with a reason. This page gathers them so a mistake is undone from one
 * screen rather than by remembering a record's address:
 *
 *   * archived owners and pets, restored by the same actions as on their own
 *     pages, behind `edit_verified_records`;
 *   * tags removed from storage, restored with their ID and code, behind
 *     `manage_tags`.
 *
 * Each section is shown only to somebody who may restore what is in it, and
 * every action checks for itself. A collar retired from an animal is not here:
 * it is that animal's history, not something removed.
 */
export default async function ArchivePage({ searchParams }: PageProps<"/archive">) {
  const viewer = await getViewer();
  const mayRestoreRecords = Boolean(viewer && can(viewer, "edit_verified_records"));
  const mayRestoreTags = Boolean(viewer && can(viewer, "manage_tags"));
  if (!mayRestoreRecords && !mayRestoreTags) return <PermissionDeniedState what="the archive" />;

  const params = await searchParams;
  const pageSize = pageSizeParam(params.pageSize);
  const [ownerRows, petRows, tagRows] = await Promise.all([
    mayRestoreRecords ? listArchivedOwners() : Promise.resolve([]),
    mayRestoreRecords ? listArchivedPets() : Promise.resolve([]),
    mayRestoreTags ? listRemovedStockTags() : Promise.resolve([]),
  ]);
  const ownersPage = pageArray(ownerRows, { page: pageParam(params.ownersPage), pageSize });
  const petsPage = pageArray(petRows, { page: pageParam(params.petsPage), pageSize });
  const tagsPage = pageArray(tagRows, { page: pageParam(params.tagsPage), pageSize });
  const returnParams = new URLSearchParams();
  if (ownersPage.page > 1) returnParams.set("ownersPage", String(ownersPage.page));
  if (petsPage.page > 1) returnParams.set("petsPage", String(petsPage.page));
  if (tagsPage.page > 1) returnParams.set("tagsPage", String(tagsPage.page));
  if (params.pageSize) returnParams.set("pageSize", String(pageSize));
  const returnTo = `/archive?${returnParams.toString()}`;
  const owners = ownersPage.rows;
  const pets = petsPage.rows;
  const tags = tagsPage.rows;
  const ownerTotal = ownersPage.total;
  const petTotal = petsPage.total;
  const tagTotal = tagsPage.total;

  // Each animal's household, archived or not — the row says which.
  const households = new Map<string, Owner>();
  for (const owner of await Promise.all(
    [...new Set(pets.map((pet) => pet.ownerId))].map((ownerId) => getOwner(ownerId)),
  )) {
    if (owner) households.set(owner.id, owner);
  }

  const nothing = ownerTotal === 0 && petTotal === 0 && tagTotal === 0;

  return (
    <>
      <PageHeader
        title="Archive"
        description="Owners, pets and tags that were archived or removed. Nothing here is deleted — restore anything put away by mistake."
      />

      {nothing ? (
        <EmptyState
          title="Nothing is archived"
          description="Archived owners and pets, and tags removed from storage, appear here and can be restored."
        />
      ) : null}

      {mayRestoreRecords && ownerTotal > 0 ? (
        <section aria-labelledby="archived-owners" className="mb-6">
          <SectionLabel id="archived-owners">Owners · {ownerTotal}</SectionLabel>
          <Card>
            <ul className="divide-border-base divide-y">
              {owners.map((owner) => (
                <ArchivedRow
                  key={owner.id}
                  testId="archived-owner"
                  title={
                    <Link
                      href={`/owners/${owner.id}?returnTo=${encodeURIComponent(returnTo)}`}
                      className="font-medium hover:underline"
                    >
                      {owner.fullName}
                    </Link>
                  }
                  detail={owner.barangayName}
                  label="Archived"
                  when={owner.archivedAt}
                  reason={owner.archiveReason}
                  action={<ArchiveRestoreButton kind="owner" id={owner.id} name={owner.fullName} />}
                />
              ))}
            </ul>
          </Card>
          <Pagination
            page={ownersPage}
            base="/archive"
            params={{
              petsPage: queryString(params.petsPage),
              tagsPage: queryString(params.tagsPage),
              pageSize: queryString(params.pageSize),
            }}
            pageParamName="ownersPage"
            noun={{ one: "archived owner", many: "archived owners" }}
          />
        </section>
      ) : null}

      {mayRestoreRecords && petTotal > 0 ? (
        <section aria-labelledby="archived-pets" className="mb-6">
          <SectionLabel id="archived-pets">Pets · {petTotal}</SectionLabel>
          <Card>
            <ul className="divide-border-base divide-y">
              {pets.map((pet) => {
                const household = households.get(pet.ownerId);
                return (
                  <ArchivedRow
                    key={pet.id}
                    testId="archived-pet"
                    title={
                      <Link
                        href={`/pets/${pet.id}?returnTo=${encodeURIComponent(returnTo)}`}
                        className="font-medium hover:underline"
                      >
                        {pet.name}
                      </Link>
                    }
                    detail={[pet.species, household?.fullName].filter(Boolean).join(" · ")}
                    badge={
                      household?.archivedAt ? (
                        <Badge tone="warning">Household archived</Badge>
                      ) : undefined
                    }
                    label="Archived"
                    when={pet.archivedAt}
                    reason={pet.archiveReason}
                    action={<ArchiveRestoreButton kind="pet" id={pet.id} name={pet.name} />}
                  />
                );
              })}
            </ul>
          </Card>
          <Pagination
            page={petsPage}
            base="/archive"
            params={{
              ownersPage: queryString(params.ownersPage),
              tagsPage: queryString(params.tagsPage),
              pageSize: queryString(params.pageSize),
            }}
            pageParamName="petsPage"
            noun={{ one: "archived pet", many: "archived pets" }}
          />
        </section>
      ) : null}

      {mayRestoreTags && tagTotal > 0 ? (
        <section aria-labelledby="removed-tags" className="mb-6">
          <SectionLabel id="removed-tags">Tags removed from storage · {tagTotal}</SectionLabel>
          <Card>
            <ul className="divide-border-base divide-y">
              {tags.map((tag) => (
                <ArchivedRow
                  key={tag.id}
                  testId="removed-tag"
                  title={<span className="font-mono text-xs font-semibold">{tag.label}</span>}
                  detail={tag.verifiedAt ? "Confirmed on a chip" : "Never scanned back"}
                  label="Removed"
                  when={tag.revokedAt}
                  reason={tag.revokedReason}
                  action={<StockTagRestore tagId={tag.id} label={tag.label} />}
                />
              ))}
            </ul>
            <p className="border-border-base text-text-subtle mt-3 border-t pt-3 text-xs">
              A restored tag keeps its ID, and its chip still carries its code, so it does not need
              writing again.
            </p>
          </Card>
          <Pagination
            page={tagsPage}
            base="/archive"
            params={{
              ownersPage: queryString(params.ownersPage),
              petsPage: queryString(params.petsPage),
              pageSize: queryString(params.pageSize),
            }}
            pageParamName="tagsPage"
            noun={{ one: "removed tag", many: "removed tags" }}
          />
        </section>
      ) : null}
    </>
  );
}

function ArchivedRow({
  testId,
  title,
  detail,
  badge,
  label,
  when,
  reason,
  action,
}: {
  testId: string;
  title: React.ReactNode;
  detail: string | null;
  badge?: React.ReactNode;
  label: string;
  when: string | null;
  reason: string | null;
  action: React.ReactNode;
}) {
  return (
    <li
      data-testid={testId}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 first:pt-0 last:pb-0"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          {title}
          {detail ? <span className="text-text-subtle text-xs">{detail}</span> : null}
          {badge}
        </div>
        {reason ? <p className="text-text-muted mt-0.5 text-xs">{reason}</p> : null}
      </div>
      {when ? (
        <time dateTime={when} className="text-text-subtle text-xs tabular-nums">
          {label} {pilotDateOf(when) ?? when}
        </time>
      ) : null}
      {action}
    </li>
  );
}
