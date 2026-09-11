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

export const metadata = { title: "Archive" };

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
export default async function ArchivePage() {
  const viewer = await getViewer();
  const mayRestoreRecords = Boolean(viewer && can(viewer, "edit_verified_records"));
  const mayRestoreTags = Boolean(viewer && can(viewer, "manage_tags"));
  if (!mayRestoreRecords && !mayRestoreTags) return <PermissionDeniedState what="the archive" />;

  const [owners, pets, tags] = await Promise.all([
    mayRestoreRecords ? listArchivedOwners() : Promise.resolve([]),
    mayRestoreRecords ? listArchivedPets() : Promise.resolve([]),
    mayRestoreTags ? listRemovedStockTags() : Promise.resolve([]),
  ]);

  // Each animal's household, archived or not — the row says which.
  const households = new Map<string, Owner>();
  for (const owner of await Promise.all(
    [...new Set(pets.map((pet) => pet.ownerId))].map((ownerId) => getOwner(ownerId)),
  )) {
    if (owner) households.set(owner.id, owner);
  }

  const nothing = owners.length === 0 && pets.length === 0 && tags.length === 0;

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

      {mayRestoreRecords && owners.length > 0 ? (
        <section aria-labelledby="archived-owners" className="mb-6">
          <SectionLabel id="archived-owners">Owners · {owners.length}</SectionLabel>
          <Card>
            <ul className="divide-border-base divide-y">
              {owners.map((owner) => (
                <ArchivedRow
                  key={owner.id}
                  testId="archived-owner"
                  title={
                    <Link href={`/owners/${owner.id}`} className="font-medium hover:underline">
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
        </section>
      ) : null}

      {mayRestoreRecords && pets.length > 0 ? (
        <section aria-labelledby="archived-pets" className="mb-6">
          <SectionLabel id="archived-pets">Pets · {pets.length}</SectionLabel>
          <Card>
            <ul className="divide-border-base divide-y">
              {pets.map((pet) => {
                const household = households.get(pet.ownerId);
                return (
                  <ArchivedRow
                    key={pet.id}
                    testId="archived-pet"
                    title={
                      <Link href={`/pets/${pet.id}`} className="font-medium hover:underline">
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
        </section>
      ) : null}

      {mayRestoreTags && tags.length > 0 ? (
        <section aria-labelledby="removed-tags" className="mb-6">
          <SectionLabel id="removed-tags">Tags removed from storage · {tags.length}</SectionLabel>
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
