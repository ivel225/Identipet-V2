import Link from "next/link";
import { ButtonLink, Card, PageHeader, RegistrationBadge } from "@/components/ui/primitives";
import { EmptyState, NoResultsState } from "@/components/ui/states";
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

          <ul className="space-y-2">
            {owners.map((owner) => (
              <li key={owner.id}>
                <Link
                  href={`/owners/${owner.id}`}
                  className="block rounded-xl focus-visible:outline-none"
                >
                  <Card className="hover:border-border-strong transition-colors">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-medium">{owner.fullName}</span>
                      <RegistrationBadge status={owner.registrationStatus} />
                      {!owner.hasHouseholdLocation ? (
                        <span className="text-warning text-xs">No household location</span>
                      ) : null}
                    </div>
                    <p className="text-text-muted mt-1 text-sm">
                      {[owner.addressLine, owner.barangayName].filter(Boolean).join(", ") ||
                        "No address on file"}
                    </p>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
