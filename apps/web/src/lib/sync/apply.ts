import { DATA_SOURCE } from "@/lib/data/source";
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
 * The database location function records its own redacted audit entry inside
 * the same transaction as the write. Sync must not add a second entry after
 * the operation returns, because a retry would turn one field capture into two
 * audit events.
 */

export { resetSyncLedger } from "./apply.fixtures";

function backend() {
  return DATA_SOURCE === "supabase" ? supabase : fixtures;
}

export async function applyOperation(
  operation: SyncOperation,
  viewer: ScanViewer,
): Promise<SyncOperationOutcome> {
  const outcome = await backend().applyOperation(operation, viewer);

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
