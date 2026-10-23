"use client";

import { useCallback, useState } from "react";
import { Badge, Card } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { VaccinationForm } from "./vaccination-form";
import type { PetSpecies, VaccinationRecord } from "@identipet/domain";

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
 * pushing the "Correct" action off the right edge of a phone where field staff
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
  const [correctingId, setCorrectingId] = useState<string | null>(null);

  // Stable identities. The form calls these from an effect keyed on the
  // callback, so a fresh arrow each render would re-fire it every render.
  const closeAdd = useCallback(() => setAdding(false), []);
  const closeCorrection = useCallback(() => setCorrectingId(null), []);

  const startCorrection = useCallback((id: string) => {
    setCorrectingId(id);
    setAdding(false);
  }, []);

  const correcting = records.find((r) => r.id === correctingId);
  const supersededCount = records.filter((r) => r.archivedAt).length;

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
              setCorrectingId(null);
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

      {correcting ? (
        <Card className="border-warning/40 mb-3">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Correcting: {correcting.vaccineName}</h3>
            <button
              type="button"
              onClick={closeCorrection}
              className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 shrink-0 items-center rounded-lg border px-3 text-sm"
            >
              Cancel
            </button>
          </div>
          <VaccinationForm
            petId={petId}
            species={species}
            correcting={correcting}
            onDone={closeCorrection}
          />
        </Card>
      ) : null}

      {records.length === 0 ? (
        <EmptyState
          title="No vaccination records"
          description={`Nothing has been recorded for ${petName} yet.`}
        />
      ) : (
        <>
          {/* Phone layout: no horizontal scroll, action always reachable. */}
          <ul className="space-y-2 sm:hidden">
            {records.map((record) => (
              <li key={record.id} data-testid="vaccination-record">
                <RecordCard
                  record={record}
                  canManage={canManage}
                  onCorrect={() => startCorrection(record.id)}
                />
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
                {records.map((record) => {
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
                        {canManage && !superseded ? (
                          <button
                            type="button"
                            onClick={() => startCorrection(record.id)}
                            className="text-primary min-h-11 text-sm hover:underline"
                          >
                            Correct
                            <span className="sr-only">
                              {" "}
                              {record.vaccineName}, {record.dateAdministered}
                            </span>
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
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

function RecordCard({
  record,
  canManage,
  onCorrect,
}: {
  record: VaccinationRecord;
  canManage: boolean;
  onCorrect: () => void;
}) {
  const superseded = Boolean(record.archivedAt);

  return (
    <Card className={superseded ? "text-text-subtle" : undefined}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={superseded ? "line-through" : "font-medium"}>{record.vaccineName}</p>
          <RecordTags record={record} />
        </div>

        {canManage && !superseded ? (
          <button
            type="button"
            onClick={onCorrect}
            className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 shrink-0 items-center rounded-lg border px-3 text-sm font-medium"
          >
            Correct
            {/* Spoken only: two records of one pet otherwise read as identical "Correct" buttons. */}
            <span className="sr-only">
              {" "}
              {record.vaccineName}, {record.dateAdministered}
            </span>
          </button>
        ) : null}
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
