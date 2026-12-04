import "server-only";
import { store } from "@/lib/data/store";
import { DATA_SOURCE } from "@/lib/data/source";
import * as supabaseAudit from "./record.supabase";
import type { AuditAction, AuditChange, AuditEvent, UserRole } from "@identipet/domain";

/**
 * The audit trail.
 *
 * Append-only by construction: this module exposes `record` and readers, and
 * nothing else. There is no update and no delete, mirroring the triggers on
 * public.audit_events that refuse both even to a privileged caller.
 *
 * WHAT GOES IN, AND WHAT MUST NOT
 *
 * Changes are recorded as REDACTED field-level summaries, never whole records.
 * An audit log that quietly accumulates every owner's phone number and address
 * becomes the least protected copy of the most sensitive data in the system —
 * readable by anyone holding view_audit_log, which is a weaker bar than
 * view_exact_location.
 *
 * So: coordinates are recorded as "set"/"changed", contact details as
 * "present"/"cleared", and free text by length. What an auditor needs is that
 * a field changed, by whom, and why — not the value it changed to. The record
 * itself is the source of truth for values, and reading it is separately
 * authorised.
 */

/** Fields whose VALUES must never reach the audit trail. */
const SENSITIVE_FIELDS = new Set([
  "longitude",
  "latitude",
  "contactNumber",
  "email",
  "addressLine",
  "tokenHash",
  "token",
  "notes",
  "distinguishingMarks",
]);

/** Describes a change without disclosing it. */
function redact(field: string, before: unknown, after: unknown): AuditChange {
  if (!SENSITIVE_FIELDS.has(field)) {
    return {
      field,
      before: before === null || before === undefined ? null : String(before),
      after: after === null || after === undefined ? null : String(after),
    };
  }

  const describe = (value: unknown): string | null => {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number") return "recorded";
    if (typeof value === "string") return `${value.length} characters`;
    return "recorded";
  };

  return { field, before: describe(before), after: describe(after) };
}

/**
 * Builds a redacted change list from two snapshots.
 *
 * Only fields that actually differ are recorded. A log full of unchanged
 * fields is a log nobody reads.
 */
export function diffFields(
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
  fields: readonly string[],
): AuditChange[] {
  const changes: AuditChange[] = [];

  for (const field of fields) {
    const from = before ? before[field] : undefined;
    const to = after[field];
    if (before && from === to) continue;
    if (!before && (to === null || to === undefined || to === "")) continue;
    changes.push(redact(field, from ?? null, to ?? null));
  }

  return changes;
}

export interface AuditActor {
  id: string;
  name: string;
  role: UserRole;
}

/** Narrows a session to the attribution the audit trail needs. */
export function actorFrom(
  viewer: { profile: { id: string; displayName: string }; role: UserRole } | null,
): AuditActor | null {
  if (!viewer) return null;
  return { id: viewer.profile.id, name: viewer.profile.displayName, role: viewer.role };
}

/**
 * Append one entry.
 *
 * Async because one of the two backends is a database. Every caller awaits it,
 * and that is deliberate rather than incidental: a write whose audit entry is
 * still in flight when the request ends is a write that may go unrecorded.
 *
 * `actor` is still taken for the fixture backend, which has no session to ask.
 * The Supabase path ignores it and lets `record_audit` derive the actor from
 * `auth.uid()` — attribution that comes from the session rather than from the
 * code being audited.
 */
export async function record(input: {
  actor: AuditActor | null;
  action: AuditAction;
  entityTable: string;
  entityId: string | null;
  reason?: string | null;
  changes?: AuditChange[];
}): Promise<void> {
  if (DATA_SOURCE === "supabase") {
    return supabaseAudit.record({
      action: input.action,
      entityTable: input.entityTable,
      entityId: input.entityId,
      reason: input.reason,
      changes: input.changes,
    });
  }

  const events = store().auditEvents;

  events.push(
    // Frozen so a later code path cannot amend an entry in place. The database
    // enforces the same thing with a trigger; this is the in-memory equivalent.
    Object.freeze({
      id: String(events.length + 1),
      occurredAt: new Date().toISOString(),
      actorId: input.actor?.id ?? null,
      actorName: input.actor?.name ?? null,
      actorRole: input.actor?.role ?? null,
      action: input.action,
      entityTable: input.entityTable,
      entityId: input.entityId,
      reason: input.reason ?? null,
      changes: input.changes ?? [],
    }) as AuditEvent,
  );
}

import { pageArray } from "@/lib/data/array-page";
import type { Page, PageRequest } from "@/lib/data/repository.types";

export interface AuditFilters {
  action?: AuditAction;
  actorId?: string;
  entityId?: string;
}

export async function listAuditEvents(
  filters: AuditFilters = {},
  limit = 100,
): Promise<AuditEvent[]> {
  if (DATA_SOURCE === "supabase") return supabaseAudit.listAuditEvents(filters, limit);

  return store()
    .auditEvents.filter((e) => {
      if (filters.action && e.action !== filters.action) return false;
      if (filters.actorId && e.actorId !== filters.actorId) return false;
      if (filters.entityId && e.entityId !== filters.entityId) return false;
      return true;
    })
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    .slice(0, limit);
}

/** One server-sliced page of audit events with total count. */
export async function listAuditEventsPage(
  filters: AuditFilters = {},
  request: PageRequest = {},
): Promise<Page<AuditEvent>> {
  if (DATA_SOURCE === "supabase") return supabaseAudit.listAuditEventsPage(filters, request);

  const matched = store()
    .auditEvents.filter((e) => {
      if (filters.action && e.action !== filters.action) return false;
      if (filters.actorId && e.actorId !== filters.actorId) return false;
      if (filters.entityId && e.entityId !== filters.entityId) return false;
      return true;
    })
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

  return pageArray(matched, request);
}
