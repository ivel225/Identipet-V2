import Link from "next/link";
import { ButtonLink, Card, PageHeader, RegistrationBadge } from "@/components/ui/primitives";
import { EmptyState, NoResultsState } from "@/components/ui/states";
import { ChevronRightMark } from "@/components/ui/icons";
import { listOwners } from "@/lib/data/repository";

export const metadata = { title: "Owners" };

export default async function OwnersPage({ searchParams }: PageProps<"/owners">) {
  const params = await searchParams;
  const rawQuery = params.q;
  const query = typeof rawQuery === "string" ? rawQuery : undefined;

  const owners = await listOwners({ search: query });

  return (
    <>
      <PageHeader
        title="Owners"
        description="Registered households in the pilot area."
        actions={<ButtonLink href="/owners/new">Register owner</ButtonLink>}
      />

      <form role="search" className="mb-4 flex gap-2">
        <label htmlFor="owner-search" className="sr-only">
          Search owners by name, contact number or address
        </label>
        <input
          id="owner-search"
          name="q"
          type="search"
          defaultValue={query ?? ""}
          placeholder="Search by name, number or address"
          className="border-border-strong bg-surface-raised min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm"
        />
        <button
          type="submit"
          className="bg-primary text-primary-fg hover:bg-primary-hover rounded-lg px-3.5 py-2 text-sm font-medium"
        >
          Search
        </button>
      </form>

      {owners.length === 0 ? (
        query ? (
          <NoResultsState query={query} />
        ) : (
          <EmptyState
            title="No owners registered yet"
            description="Registered households will appear here once staff or field personnel add them."
          />
        )
      ) : (
        <>
          <p aria-live="polite" className="text-text-subtle mb-2 text-xs">
            {owners.length} {owners.length === 1 ? "owner" : "owners"}
            {query ? ` matching “${query}”` : ""}
          </p>

          {/*
            One container, rules between the records — not one card each.

            A register of households is a single list, and boxing every row
            said the opposite: six equally-weighted objects floating apart.
            Rules carry the same separation at a fraction of the visual weight,
            and the eye can run down the column of names instead of stepping
            over six borders to do it.
          */}
          <Card className="!p-0" elevation="resting">
            <ul className="divide-border-base divide-y">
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
                        {!owner.hasHouseholdLocation ? (
                          <span className="text-warning text-xs font-medium">
                            No household location
                          </span>
                        ) : null}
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
        </>
      )}
    </>
  );
}
