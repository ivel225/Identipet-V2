import Link from "next/link";
import { Card, PageHeader, VaccinationBadge } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { ChevronRightMark } from "@/components/ui/icons";
import { listBarangays } from "@/lib/data/repository";
import { listDue } from "@/lib/vaccination/due";
import { getViewer } from "@/lib/session/viewer";
import { pageArray } from "@/lib/data/array-page";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import { Pagination } from "@/components/ui/pagination";

export const metadata = { title: "Vaccinations due" };

/**
 * Vaccinations due: the round's work list.
 *
 * Every vaccination records when the next dose is due, and nothing surfaced
 * it — the register said what had been done, never what to do next. This is
 * that list: overdue first, longest overdue at the top, then everything due in
 * the next 30 days, narrowed to one barangay when a round is being planned.
 *
 * Open to every signed-in role. It names animals and households by barangay,
 * which the Pets and Owners registers already show them, and field personnel
 * are the people who walk the rounds. No contact details or coordinates.
 */
export default async function DuePage({
  searchParams,
}: {
  searchParams: Promise<{ barangay?: string; page?: string; pageSize?: string }>;
}) {
  const viewer = await getViewer();
  if (!viewer?.active) return null;

  const params = await searchParams;
  const barangay = params.barangay?.trim() || undefined;
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);

  const [due, barangays] = await Promise.all([listDue({ barangayId: barangay }), listBarangays()]);
  const duePage = pageArray(due.rows, { page, pageSize });
  const returnParams = new URLSearchParams();
  if (barangay) returnParams.set("barangay", barangay);
  if (duePage.page > 1) returnParams.set("page", String(duePage.page));
  if (pageSize) returnParams.set("pageSize", String(pageSize));
  const returnTo = `/due?${returnParams.toString()}`;

  return (
    <>
      <PageHeader
        title="Vaccinations due"
        description="Animals overdue for a vaccination, then those due within 30 days."
      />

      <form className="mb-4 flex flex-wrap gap-2 sm:flex-nowrap">
        <label htmlFor="due-barangay" className="sr-only">
          Barangay
        </label>
        <select
          id="due-barangay"
          name="barangay"
          defaultValue={barangay ?? ""}
          className="border-border-strong bg-surface-raised min-h-11 min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm"
        >
          <option value="">All barangays</option>
          {barangays.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover min-h-11 shrink-0 rounded-lg px-4 py-2 text-sm font-medium"
        >
          Apply filter
        </button>
      </form>

      <p className="text-text-muted mb-4 text-sm" data-testid="due-counts">
        <span className="text-danger font-semibold">{due.overdue} overdue</span>
        {" · "}
        <span className="text-warning font-semibold">{due.dueSoon} due soon</span>
      </p>

      {duePage.total === 0 ? (
        <EmptyState
          title="Nothing is due"
          description={
            barangay
              ? "No animal in this barangay is overdue or due in the next 30 days."
              : "No registered animal is overdue or due in the next 30 days."
          }
        />
      ) : (
        <Card>
          <ul className="divide-border-base divide-y" data-testid="due-list">
            {duePage.rows.map((row) => (
              <li key={row.petId}>
                <Link
                  href={`/pets/${row.petId}?returnTo=${encodeURIComponent(returnTo)}`}
                  className="hover:bg-surface-sunken flex items-center gap-3 px-1 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{row.petName}</span>
                      <VaccinationBadge standing={row.standing} />
                    </div>
                    <p className="text-text-muted mt-1 text-sm">
                      {[row.ownerName, row.barangayName].filter(Boolean).join(" · ")}
                    </p>
                    <p className="text-text-subtle mt-0.5 text-xs">
                      {row.vaccines.map((v) => `${v.vaccineName} due ${v.nextDueDate}`).join(" · ")}
                    </p>
                  </div>
                  <ChevronRightMark />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Pagination
        page={duePage}
        base="/due"
        params={{ barangay, pageSize: pageSize ? String(pageSize) : undefined }}
        noun={{ one: "due animal", many: "due animals" }}
      />
    </>
  );
}
