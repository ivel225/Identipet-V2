import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { AuditAction, AuditChange, AuditEvent } from "@identipet/domain";
import type { AuditFilters } from "./record";

/**
 * The audit trail, in PostgreSQL.
 *
 * Writes go through the `record_audit` RPC rather than an insert. That
 * function is SECURITY DEFINER and derives the actor from `auth.uid()` itself,
 * so the attribution on an audit entry is the session's, not a value the
 * calling code passed in and could have got wrong. An audit trail whose "who"
 * comes from the same code being audited is worth noticeably less.
 *
 * There is no update and no delete here, and there could not be: the triggers
 * on `public.audit_events` refuse both, which the schema-invariant suite
 * proves by trying.
 */

/**
 * Redacted changes, as the two JSONB snapshots the table stores.
 *
 * `AuditChange[]` is what the interface renders and what the redaction rules
 * produce; `before_data`/`after_data` is what the column shape is. Rather than
 * storing the array whole in one column — which would leave the other empty
 * and the column names lying — each side is projected into its own object, so
 * the row means what its columns say and the pair round-trips back into the
 * same list.
 */
function toSnapshots(changes: AuditChange[]): {
  before: Record<string, string | null> | null;
  after: Record<string, string | null> | null;
} {
  if (changes.length === 0) return { before: null, after: null };

  const before: Record<string, string | null> = {};
  const after: Record<string, string | null> = {};
  for (const change of changes) {
    before[change.field] = change.before;
    after[change.field] = change.after;
  }
  return { before, after };
}

/** The inverse, for the reader. */
function toChanges(
  before: Record<string, string | null> | null,
  after: Record<string, string | null> | null,
): AuditChange[] {
  const fields = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...fields].map((field) => ({
    field,
    before: before?.[field] ?? null,
    after: after?.[field] ?? null,
  }));
}

export async function record(input: {
  action: AuditAction;
  entityTable: string;
  entityId: string | null;
  reason?: string | null;
  changes?: AuditChange[];
}): Promise<void> {
  const supabase = await createClient();
  const { before, after } = toSnapshots(input.changes ?? []);

  const { error } = await supabase.rpc("record_audit", {
    p_action: input.action,
    p_entity_table: input.entityTable,
    p_entity_id: input.entityId,
    p_reason: input.reason ?? null,
    p_before: before,
    p_after: after,
  });

  if (error) {
    /*
      The change has ALREADY landed. That decides this.

      A Server Action commits through its write RPC and then calls this, in a
      second round trip — not one transaction, because the `changes` array is
      diffed in TypeScript from the returned row, and expressing that in SQL
      would mean writing a diff per entity a second time. Closing the gap
      properly means moving `record_audit` inside each write, and most writes
      here are direct PostgREST table operations rather than functions, so that
      is a rewrite of the whole write layer into stored procedures. Checklist
      item 22 carries it.

      This used to throw, with a comment claiming that left the person "a
      refusal, which is recoverable". It did not. The household exists; nothing
      catches the throw; it reaches Next's error boundary, and the operator sees
      a generic failure for an operation that SUCCEEDED. The natural response is
      to do it again — and that turns one transient fault into a duplicate
      household in a rabies register.

      So the trade is between two harms, and only one of them is caused by us.
      The audit gap happens in EITHER branch: the row is written and the entry
      is not, whatever we return. The duplicate happens only if the operator is
      told the change failed when it did not. A duplicate household is data that
      has to be found, archived and merged; the gap is a record-keeping hole
      that is already open. So we stop misleading the operator, and make the
      hole recoverable by hand instead.

      Not retried, deliberately. `record_audit` has no idempotency key, so a
      retry after a lost response writes a SECOND entry for one change — and an
      audit trail that occasionally double-reports an edit is a worse thing to
      hand somebody investigating one than a gap they can see in the log.
    */
    console.error(
      "AUDIT-GAP: the change below was applied and could NOT be recorded. " +
        "Re-enter it by hand from this line.",
      JSON.stringify({
        action: input.action,
        entityTable: input.entityTable,
        entityId: input.entityId,
        reason: input.reason ?? null,
        before,
        after,
        failedAt: new Date().toISOString(),
        cause: error.message,
      }),
    );
  }
}

import { resolvePage, toPage } from "@/lib/data/page-request";
import type { Page, PageRequest } from "@/lib/data/repository.types";

type AuditRow = {
  id: number | string;
  occurred_at: string;
  actor_id: string | null;
  actor_role: AuditEvent["actorRole"];
  action: AuditAction;
  entity_table: string;
  entity_id: string | null;
  reason: string | null;
  before_data: Record<string, string | null> | null;
  after_data: Record<string, string | null> | null;
  profiles?: { display_name: string } | null;
};

function toAuditEvent(r: AuditRow): AuditEvent {
  return {
    id: String(r.id),
    occurredAt: r.occurred_at,
    actorId: r.actor_id,
    actorName: r.profiles?.display_name ?? null,
    actorRole: r.actor_role,
    action: r.action,
    entityTable: r.entity_table,
    entityId: r.entity_id,
    reason: r.reason,
    changes: toChanges(r.before_data, r.after_data),
  };
}

export async function listAuditEvents(
  filters: AuditFilters = {},
  limit = 100,
): Promise<AuditEvent[]> {
  const supabase = await createClient();

  /*
    The actor's display name comes from the joined profile rather than being
    denormalised into the audit row. A name copied at write time would keep
    showing what somebody was called when the entry was made — arguably
    defensible for an audit trail, but it also means a renamed account leaves a
    trail attributed to a person who no longer appears in the staff list.
  */
  let query = supabase
    .from("audit_events")
    .select(
      "id, occurred_at, actor_id, actor_role, action, entity_table, entity_id, " +
        "reason, before_data, after_data, profiles!audit_events_actor_id_fkey ( display_name )",
    )
    .order("occurred_at", { ascending: false })
    .limit(limit);

  if (filters.action) query = query.eq("action", filters.action);
  if (filters.actorId) query = query.eq("actor_id", filters.actorId);
  if (filters.entityId) query = query.eq("entity_id", filters.entityId);

  const { data, error } = await query;
  if (error) throw new Error(`listAuditEvents: ${error.message}`);

  return ((data ?? []) as unknown as AuditRow[]).map(toAuditEvent);
}

/** One server-paged slice of audit events, clamped against the exact count. */
export async function listAuditEventsPage(
  filters: AuditFilters = {},
  request: PageRequest = {},
): Promise<Page<AuditEvent>> {
  const supabase = await createClient();

  const build = (columns: string, head: boolean) => {
    let query = supabase.from("audit_events").select(columns, { count: "exact", head });
    if (filters.action) query = query.eq("action", filters.action);
    if (filters.actorId) query = query.eq("actor_id", filters.actorId);
    if (filters.entityId) query = query.eq("entity_id", filters.entityId);
    return query;
  };

  const counted = await build("id", true);
  if (counted.error) throw new Error(`listAuditEventsPage: ${counted.error.message}`);
  const total = counted.count ?? 0;
  const resolved = resolvePage(request, total);
  if (total === 0) return toPage([], 0, resolved);

  const { data, error } = await build(
    "id, occurred_at, actor_id, actor_role, action, entity_table, entity_id, " +
      "reason, before_data, after_data, profiles!audit_events_actor_id_fkey ( display_name )",
    false,
  )
    .order("occurred_at", { ascending: false })
    .order("id", { ascending: false })
    .range(resolved.from, resolved.to);

  if (error) throw new Error(`listAuditEventsPage: ${error.message}`);
  return toPage(((data ?? []) as unknown as AuditRow[]).map(toAuditEvent), total, resolved);
}
