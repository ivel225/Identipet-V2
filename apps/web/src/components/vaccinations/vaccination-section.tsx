"use client";

import { useCallback, useRef, useState } from "react";
import { Badge, Card } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { VaccinationForm } from "./vaccination-form";
import { DEFAULT_PAGE_SIZE, type PetSpecies, type VaccinationRecord } from "@identipet/domain";
import { ClientPagination } from "@/components/ui/client-pagination";

/**
 * Vaccination history, plus the controls to add and correct.
 *
 * Corrected records stay on screen, marked, next to the record that replaced
 * them. That is deliberate: the whole reason corrections do not overwrite is
 * so someone can reconstruct what was believed at the time and why it changed.
 * Hiding the superseded row in the UI would throw that away at the last step.
 *
 * Two presentations, one dataset. Below `sm` the records render as cards; a
 * five-column table needs ~44rem and would otherwise scroll horizontally,
 * pushing the "View" action off the right edge of a phone where field staff
 * cannot reach it without sideways scrolling.
 */
export function VaccinationSection({
  petId,
  petName,
  species,
  records,
  canManage,
}: {
  petId: string;
  petName: string;
  /** Drives which vaccines the form offers. A canine-only vaccine must not be
   *  selectable for a cat: the resulting record looks valid forever after. */
  species: PetSpecies;
  records: VaccinationRecord[];
  canManage: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [requestedPage, setRequestedPage] = useState(1);
  const dialog = useRef<HTMLDialogElement>(null);

  // Stable identities. The form calls these from an effect keyed on the
  // callback, so a fresh arrow each render would re-fire it every render.
  const closeAdd = useCallback(() => setAdding(false), []);
  const closeRecord = useCallback(() => dialog.current?.close(), []);
  const view = (id: string) => {
    setViewingId(id);
    setCorrecting(false);
    setAdding(false);
    dialog.current?.showModal();
  };
  const viewed = records.find((record) => record.id === viewingId);
  const mayCorrect = canManage && viewed && !viewed.archivedAt;
  const supersededCount = records.filter((r) => r.archivedAt).length;
  const pageCount = Math.max(1, Math.ceil(records.length / DEFAULT_PAGE_SIZE));
  const page = Math.min(requestedPage, pageCount);
  const visibleRecords = records.slice((page - 1) * DEFAULT_PAGE_SIZE, page * DEFAULT_PAGE_SIZE);

  return (
    <section aria-labelledby="vaccinations" className="mt-6">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="vaccinations" className="text-sm font-semibold">
          Vaccination history
        </h2>

        {canManage ? (
          <button
            type="button"
            onClick={() => {
              setAdding((v) => !v);
            }}
            aria-expanded={adding}
            className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
          >
            {adding ? "Cancel" : "Add vaccination"}
          </button>
        ) : (
          <span className="text-text-subtle text-xs">View only</span>
        )}
      </div>

      {adding ? (
        <Card className="mb-3">
          <VaccinationForm petId={petId} species={species} onDone={closeAdd} />
        </Card>
      ) : null}

      <dialog
        ref={dialog}
        aria-labelledby="vaccination-detail-title"
        className="bg-surface-raised text-text fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-2xl p-5 shadow-xl backdrop:bg-black/40"
        onClose={() => {
          setViewingId(null);
          setCorrecting(false);
        }}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h3 id="vaccination-detail-title" className="text-base font-semibold">
            {correcting ? `Correcting: ${viewed?.vaccineName ?? ""}` : "Vaccination record"}
          </h3>
          <button
            type="button"
            onClick={closeRecord}
            className="border-border-strong hover:bg-surface-sunken min-h-11 rounded-lg border px-3 text-sm"
          >
            Close
          </button>
        </div>
        {viewed && correcting && canManage ? (
          <>
            <VaccinationForm
              petId={petId}
              species={species}
              correcting={viewed}
              onDone={closeRecord}
            />
            <button
              type="button"
              onClick={() => setCorrecting(false)}
              className="text-primary mt-2 min-h-11 px-3 text-sm hover:underline"
            >
              Cancel correction
            </button>
          </>
        ) : viewed ? (
          <>
            <VaccinationDetails record={viewed} />
            {mayCorrect ? (
              <button
                type="button"
                className="text-primary mt-4 min-h-11 text-sm font-medium hover:underline"
                onClick={() => setCorrecting(true)}
              >
                Correct this record
              </button>
            ) : null}
          </>
        ) : null}
      </dialog>

      {records.length === 0 ? (
        <EmptyState
          title="No vaccination records"
          description={`Nothing has been recorded for ${petName} yet.`}
        />
      ) : (
        <>
          {/* Phone layout: no horizontal scroll, action always reachable. */}
          <ul className="space-y-2 sm:hidden">
            {visibleRecords.map((record) => (
              <li key={record.id} data-testid="vaccination-record">
                <RecordCard record={record} onView={() => view(record.id)} />
              </li>
            ))}
          </ul>

          {/* Wider screens: the full table. */}
          <Card
            className="hidden overflow-x-auto p-0 sm:block"
            tabIndex={0}
            role="region"
            aria-label={`Vaccination history for ${petName}, scrollable`}
          >
            <table className="w-full min-w-[40rem] text-sm">
              <caption className="sr-only">
                Vaccination records for {petName}, most recent first. Corrected records are retained
                and marked.
              </caption>
              <thead>
                <tr className="border-border-base text-text-subtle border-b text-left text-xs uppercase">
                  <th scope="col" className="px-4 py-2 font-medium">
                    Vaccine
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Administered
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Next due
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Batch / lot
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-border-base divide-y">
                {visibleRecords.map((record) => {
                  const superseded = Boolean(record.archivedAt);
                  return (
                    <tr
                      key={record.id}
                      data-testid="vaccination-record"
                      className={superseded ? "text-text-subtle" : undefined}
                    >
                      <td className="px-4 py-2">
                        <span className={superseded ? "line-through" : "font-medium"}>
                          {record.vaccineName}
                        </span>
                        <RecordTags record={record} />
                        {record.archiveReason ? (
                          <p className="mt-1 text-xs">Reason: {record.archiveReason}</p>
                        ) : null}
                      </td>
                      <td className="px-4 py-2 tabular-nums">{record.dateAdministered}</td>
                      <td className="px-4 py-2 tabular-nums">{record.nextDueDate ?? "—"}</td>
                      <td className="px-4 py-2">{record.batchLot ?? "—"}</td>
                      <td className="px-4 py-2 text-right">
                        <ViewButton record={record} onView={() => view(record.id)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
          <ClientPagination
            page={page}
            total={records.length}
            noun="vaccination records"
            onPage={setRequestedPage}
          />
        </>
      )}

      {supersededCount > 0 ? (
        <p className="text-text-subtle mt-2 text-xs">
          {supersededCount} corrected {supersededCount === 1 ? "record is" : "records are"} shown
          above and retained for audit. They do not count towards vaccination status.
        </p>
      ) : null}
    </section>
  );
}

function RecordTags({ record }: { record: VaccinationRecord }) {
  if (!record.archivedAt && !record.correctedFromId) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {record.archivedAt ? <Badge tone="neutral">Corrected</Badge> : null}
      {record.correctedFromId ? <Badge tone="info">Correction</Badge> : null}
    </div>
  );
}

function RecordCard({ record, onView }: { record: VaccinationRecord; onView: () => void }) {
  const superseded = Boolean(record.archivedAt);

  return (
    <Card className={superseded ? "text-text-subtle" : undefined}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={superseded ? "line-through" : "font-medium"}>{record.vaccineName}</p>
          <RecordTags record={record} />
        </div>

        <ViewButton record={record} onView={onView} />
      </div>

      <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
        <div>
          <dt className="text-text-subtle">Administered</dt>
          <dd className="tabular-nums">{record.dateAdministered}</dd>
        </div>
        <div>
          <dt className="text-text-subtle">Next due</dt>
          <dd className="tabular-nums">{record.nextDueDate ?? "—"}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-text-subtle">Batch / lot</dt>
          <dd>{record.batchLot ?? "—"}</dd>
        </div>
      </dl>

      {record.archiveReason ? (
        <p className="border-border-base mt-2 border-t pt-2 text-xs">
          Reason: {record.archiveReason}
        </p>
      ) : null}
    </Card>
  );
}

function ViewButton({ record, onView }: { record: VaccinationRecord; onView: () => void }) {
  return (
    <button
      type="button"
      onClick={onView}
      className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 shrink-0 items-center rounded-lg border px-3 text-sm font-medium"
    >
      View
      <span className="sr-only">{` ${record.vaccineName}, ${record.dateAdministered}`}</span>
    </button>
  );
}

function VaccinationDetails({ record }: { record: VaccinationRecord }) {
  const fields = [
    ["Vaccine", record.vaccineName],
    ["Date given", record.dateAdministered],
    ["Next due", record.nextDueDate],
    ["Dose", record.dose],
    ["Manufacturer", record.manufacturer],
    ["Batch / lot", record.batchLot],
    ["Administered by", record.administeredBy],
    ["Facility", record.facility],
    ["Notes", record.notes],
  ];
  if (record.archivedAt) {
    fields.push(
      [
        "Corrected on",
        new Intl.DateTimeFormat("en-PH", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "Asia/Manila",
        }).format(new Date(record.archivedAt)),
      ],
      ["Reason", record.archiveReason],
    );
  }
  return (
    <dl className="grid gap-x-4 gap-y-3 text-sm sm:grid-cols-2">
      {fields.map(([label, value]) => (
        <div
          key={label}
          className={label === "Notes" || label === "Reason" ? "sm:col-span-2" : undefined}
        >
          <dt className="text-text-subtle text-xs">{label}</dt>
          <dd className="wrap-break-word whitespace-pre-wrap">
            {value && value.trim() ? value : "—"}
          </dd>
        </div>
      ))}
    </dl>
  );
}
