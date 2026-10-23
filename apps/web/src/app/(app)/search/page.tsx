import { LiveSearchInput } from "@/components/ui/live-search-input";
import { AnnounceResults, ResultStatus } from "@/components/ui/result-announcer";
import Link from "next/link";
import { Suspense } from "react";
import { Card, PageHeader, RegistrationBadge, TagBadge } from "@/components/ui/primitives";
import { ListSkeleton } from "@/components/ui/states";
import { ChevronRightMark } from "@/components/ui/icons";
import {
  getOwner,
  listActiveTags,
  listOwnersPage,
  listPetsPage,
  listUnassignedTags,
} from "@/lib/data/repository";
import { getViewer } from "@/lib/session/viewer";
import { can } from "@identipet/domain";

export const metadata = { title: "Search" };

/**
 * One box across the whole register.
 *
 * Every list on this site could already search itself, which is only useful to
 * somebody who knows which list to open. "Aquino" is a household, "Bantay" is
 * an animal and "CDO-000007" is a tag, and a clerk on the telephone has one of
 * the three and no idea which — so this asks all of them at once and says
 * which kind each answer is.
 *
 * ## It adds no new way to read anything
 *
 * Every section goes through the same entitlement-checked read its own list
 * uses: archived records stay out, the tag section is drawn only for somebody
 * who manages tags, and the rows link to pages that check again on arrival.
 * A search box is a convenience over reads that already exist; if it could
 * reach something the lists cannot, that would be a hole rather than a
 * feature.
 *
 * ## Deliberately shallow
 *
 * Five of each kind, with a link to the list for the rest. The question this
 * answers is "where is this record", not "how many match" — and a page that
 * paginates three registers at once answers neither well.
 */

const PER_KIND = 5;
const STATUS_ID = "global-search-status";

/** Enough to tell a household from an animal from a tag at a glance. */
function Section({
  title,
  children,
  more,
}: {
  title: string;
  children: React.ReactNode;
  more?: { href: string; label: string };
}) {
  return (
    <section className="mb-6">
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <p className="text-text-subtle text-[0.6875rem] font-semibold tracking-[0.14em] uppercase">
          {title}
        </p>
        {more ? (
          <Link href={more.href} className="text-primary text-xs hover:underline">
            {more.label}
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function Row({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <li>
      <Link
        href={href}
        className="group hover:bg-surface-sunken flex items-center gap-4 px-4 py-3.5 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
      >
        <div className="min-w-0 flex-1">{children}</div>
        <ChevronRightMark
          size={16}
          className="text-text-subtle group-hover:text-primary shrink-0 transition-transform duration-150 group-hover:translate-x-0.5"
        />
      </Link>
    </li>
  );
}

async function Results({ query, mayManageTags }: { query: string; mayManageTags: boolean }) {
  /*
    Asked in parallel. Three sequential round trips would put the slowest one
    on the end of the other two, and owner search is the slowest read in the
    application — duplicate detection runs a trigram comparison on that path.
  */
  const [owners, pets, tags] = await Promise.all([
    listOwnersPage({ search: query }, { pageSize: PER_KIND }),
    listPetsPage({ search: query }, { pageSize: PER_KIND }),
    mayManageTags
      ? Promise.all([listUnassignedTags(), listActiveTags()]).then(([stock, active]) =>
          // By id: a confirmed tag still in storage is in both lists, and would
          // otherwise be shown and counted twice.
          [...new Map([...stock, ...active].map((tag) => [tag.id, tag])).values()].filter((tag) =>
            (tag.label ?? "").toLowerCase().includes(query.toLowerCase()),
          ),
        )
      : Promise.resolve([]),
  ]);

  const petOwners = await Promise.all(pets.rows.map((pet) => getOwner(pet.ownerId)));
  const shownTags = tags.slice(0, PER_KIND);
  const nothing = owners.total === 0 && pets.total === 0 && shownTags.length === 0;

  // One sentence for all three kinds: "2 households and 1 animal match “Aquino”."
  const counts = [
    [owners.total, "household", "households"],
    [pets.total, "animal", "animals"],
    [tags.length, "collar tag", "collar tags"],
  ] as const;
  const found = counts
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  const listed =
    found.length > 1 ? `${found.slice(0, -1).join(", ")} and ${found.at(-1)}` : found[0];
  const total = counts.reduce((sum, [n]) => sum + n, 0);
  const sentence = nothing
    ? `No households, animals or collar tags match “${query}”.`
    : `${listed} ${total === 1 ? "matches" : "match"} “${query}”.`;
  const announce = <AnnounceResults target={STATUS_ID} message={sentence} />;

  if (nothing) {
    return (
      <Card>
        {announce}
        <p className="text-sm font-medium">Nothing matches “{query}”.</p>
        <p className="text-text-muted mt-1 text-sm">
          Households and animals are matched on name, and households also on contact number and
          address. A tag is matched on its printed ID. Archived records are not searched — the
          Archive page lists those.
        </p>
      </Card>
    );
  }

  return (
    <>
      {announce}
      {owners.total > 0 ? (
        <Section
          title={`Households · ${owners.total}`}
          more={
            owners.total > PER_KIND
              ? { href: `/owners?q=${encodeURIComponent(query)}`, label: "All matches" }
              : undefined
          }
        >
          <Card className="!p-0" elevation="resting">
            <ul data-testid="search-owners" className="divide-border-base divide-y">
              {owners.rows.map((owner) => (
                <Row key={owner.id} href={`/owners/${owner.id}`}>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="group-hover:text-primary font-medium transition-colors">
                      {owner.fullName}
                    </span>
                    <RegistrationBadge status={owner.registrationStatus} />
                  </div>
                  <p className="text-text-muted mt-1 truncate text-sm">
                    {[owner.addressLine, owner.barangayName].filter(Boolean).join(", ") ||
                      "No address on file"}
                  </p>
                </Row>
              ))}
            </ul>
          </Card>
        </Section>
      ) : null}

      {pets.total > 0 ? (
        <Section
          title={`Animals · ${pets.total}`}
          more={
            pets.total > PER_KIND
              ? { href: `/pets?q=${encodeURIComponent(query)}`, label: "All matches" }
              : undefined
          }
        >
          <Card className="!p-0" elevation="resting">
            <ul data-testid="search-pets" className="divide-border-base divide-y">
              {pets.rows.map((pet, index) => (
                <Row key={pet.id} href={`/pets/${pet.id}`}>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="group-hover:text-primary font-medium transition-colors">
                      {pet.name}
                    </span>
                    <RegistrationBadge status={pet.registrationStatus} />
                  </div>
                  <p className="text-text-muted mt-1 truncate text-sm">
                    {[pet.breed, pet.color].filter(Boolean).join(" · ")}
                    {petOwners[index] ? ` · ${petOwners[index]!.fullName}` : ""}
                  </p>
                </Row>
              ))}
            </ul>
          </Card>
        </Section>
      ) : null}

      {shownTags.length > 0 ? (
        <Section title={`Collar tags · ${tags.length}`}>
          <Card className="!p-0" elevation="resting">
            <ul data-testid="search-tags" className="divide-border-base divide-y">
              {shownTags.map((tag) => (
                /*
                  A tag links to the animal wearing it, or to storage when it is
                  not on one. The tag itself has no page: what somebody holding
                  a collar wants is the record, not the row.
                */
                <Row key={tag.id} href={tag.petId ? `/pets/${tag.petId}` : "/tags"}>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="group-hover:text-primary font-mono text-sm font-medium transition-colors">
                      {tag.label ?? "No ID"}
                    </span>
                    <TagBadge status={tag.status} />
                  </div>
                  <p className="text-text-muted mt-1 truncate text-sm">
                    {tag.petId ? "On an animal — open its record" : "In tag storage"}
                  </p>
                </Row>
              ))}
            </ul>
          </Card>
        </Section>
      ) : null}
    </>
  );
}

export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  // Nobody signed in: let the layout's redirect answer. See owners/page.tsx.
  const viewer = await getViewer();
  if (!viewer) return null;

  const params = await searchParams;
  const raw = typeof params.q === "string" ? params.q.trim() : "";
  const mayManageTags = can(viewer, "manage_tags");

  return (
    <>
      <PageHeader
        parent={{ href: "/", label: "Dashboard" }}
        title="Search"
        description="Households, animals and collar tags at once."
      />

      <form role="search" className="mb-6 flex flex-wrap gap-2">
        <label htmlFor="global-search" className="sr-only">
          Search households, animals and collar tags
        </label>
        <LiveSearchInput
          id="global-search"
          name="q"
          type="search"
          autoFocus
          defaultValue={raw}
          placeholder={
            mayManageTags ? "Name, number, address or tag ID" : "Name, number or address"
          }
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

      {raw === "" ? (
        <Card>
          <p className="text-sm font-medium">Type a name, a number, an address or a tag ID.</p>
          <p className="text-text-muted mt-1 text-sm">
            This looks in households and animals at once
            {mayManageTags ? ", and in the collar tags you manage" : ""}. Each result says which it
            is, so a name that belongs to both does not have to be guessed at.
          </p>
        </Card>
      ) : (
        <Suspense key={raw} fallback={<ListSkeleton />}>
          <Results query={raw} mayManageTags={mayManageTags} />
        </Suspense>
      )}
    </>
  );
}
