import { DATA_SOURCE } from "@/lib/data/source";
import { getProfile } from "@/lib/data/repository";
import { record, type AuditActor } from "@/lib/audit/record";
import type { ScanViewer } from "@/lib/scan/resolve";
import * as fixtures from "./apply.fixtures";
import * as supabase from "./apply.supabase";
import type { SyncOperation, SyncOperationOutcome } from "@identipet/domain";

/**
 * Applying queued offline operations. The seam between sync and its backend.
 *
 * Two implementations satisfy one contract, as everywhere else:
 *
 *   * `apply.fixtures.ts` — in-memory, with a Map standing in for the ledger.
 *   * `apply.supabase.ts` — one RPC per operation, ledger and record written
 *     in the same transaction.
 *
 * What lives HERE rather than in either backend is the audit entry, so a
 * synced location capture reaches the trail by the same path as one recorded
 * from a desk. A second audit path that only offline work travelled would be a
 * second thing to keep in step, and the one that gets forgotten is always the
 * one nobody looks at.
 */

export { resetSyncLedger } from "./apply.fixtures";

function backend() {
  return DATA_SOURCE === "supabase" ? supabase : fixtures;
}

/**
 * The audit actor for a synced operation.
 *
 * `actorFrom` takes a session, which carries the display name. A sync request
 * carries only a ScanViewer — an id, a role and whether the account is active —
 * so the name is looked up rather than left blank in the trail.
 */
async function actorFor(viewer: ScanViewer): Promise<AuditActor | null> {
  const profile = await getProfile(viewer.id);
  if (!profile) return null;
  return { id: profile.id, name: profile.displayName, role: viewer.role };
}

export async function applyOperation(
  operation: SyncOperation,
  viewer: ScanViewer,
): Promise<SyncOperationOutcome> {
  const outcome = await backend().applyOperation(operation, viewer);

  /*
    Only a location capture is audited, and only when it actually landed.

    A duplicate is a retry of work already recorded; auditing it again would
    put two entries in the trail for one thing that happened once, which is
    precisely the confusion an auditor cannot resolve after the fact.

    The coordinates themselves never reach the trail: `view_audit_log` is a
    weaker bar than `view_exact_location`, so logging the values would route
    round the gate that protects them.
  */
  if (outcome.status === "applied" && operation.entity === "household_location") {
    await record({
      actor: await actorFor(viewer),
      action: "location.captured",
      entityTable: "owners",
      entityId: outcome.entityId,
      reason: "Captured in the field and synced from a device.",
      changes: [{ field: "householdLocation", before: null, after: "recorded" }],
    });
  }

  return outcome;
}

export async function applyBatch(
  operations: SyncOperation[],
  viewer: ScanViewer,
): Promise<SyncOperationOutcome[]> {
  /*
    Sequential on purpose, and in two senses.

    A pet_draft may depend on an owner_draft applied earlier in the same batch,
    and the device queues them in capture order — so the operations cannot be
    reordered. They also cannot run concurrently: recording an audit entry is
    awaited, and `Promise.all` over these would interleave the dependency
    resolution with entries for operations that had not landed yet. A for-of
    keeps both guarantees.
  */
  const outcomes: SyncOperationOutcome[] = [];
  for (const operation of operations) {
    outcomes.push(await applyOperation(operation, viewer));
  }
  return outcomes;
}
