import { Card, PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { requireCapability } from "@/lib/session/guard";
import { getViewer } from "@/lib/session/viewer";
import { can } from "@identipet/domain";

export const metadata = { title: "Reports" };

const REPORTS = [
  {
    kind: "vaccinations-due",
    name: "Vaccinations due",
    description:
      "Every registered animal that is overdue or due within 30 days, with its owner and barangay. Animals already up to date are omitted.",
  },
  {
    kind: "owners",
    name: "Owner register",
    description: "All registered households, their barangay, registration status and pet count.",
  },
  {
    kind: "pets",
    name: "Pet register",
    description: "All registered animals with owner, derived age and whether a tag is active.",
  },
] as const;

export default async function ReportsPage() {
  const { allowed } = await requireCapability("export_reports");
  if (!allowed) return <PermissionDeniedState what="reports" />;

  const viewer = await getViewer();
  const includesCoordinates = viewer ? can(viewer, "view_exact_location") : false;

  return (
    <>
      <PageHeader
        title="Reports"
        description="CSV extracts for the pilot review. Every export is recorded in the audit log."
      />

      <div
        className={`mb-4 rounded-xl border p-3 text-sm ${
          includesCoordinates
            ? "border-warning/40 bg-warning-soft text-warning"
            : "border-border-base bg-surface-sunken text-text-muted"
        }`}
      >
        {includesCoordinates ? (
          <>
            <p className="font-medium">These exports include exact household coordinates</p>
            <p className="mt-1">
              You hold the exact-location permission, so the owner register will contain precise
              points. Treat the downloaded file as you would the register itself.
            </p>
          </>
        ) : (
          <p>
            Coordinate columns will read <strong>restricted</strong> in your exports — you do not
            hold the exact-location permission. Every other column is included.
          </p>
        )}
      </div>

      <ul className="space-y-3">
        {REPORTS.map((report) => (
          <li key={report.kind}>
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold">{report.name}</h2>
                  <p className="text-text-muted mt-1 text-sm">{report.description}</p>
                </div>
                <a
                  href={`/api/reports/${report.kind}`}
                  download
                  className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 shrink-0 items-center rounded-lg px-4 text-sm font-medium"
                >
                  Download CSV
                </a>
              </div>
            </Card>
          </li>
        ))}
      </ul>

      <p className="text-text-subtle mt-4 text-xs">
        Files are UTF-8 with a byte-order mark so Excel reads accented names correctly, and values
        beginning with =, +, - or @ are escaped so a spreadsheet does not treat recorded text as a
        formula.
      </p>
    </>
  );
}
