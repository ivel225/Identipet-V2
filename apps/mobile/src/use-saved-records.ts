import { useEffect, useState } from "react";
import { savedRecords, type CachedOwner, type CachedPet, type RecordKind } from "./record-cache";
import type { OfflineAccess } from "./scope";
import { useSession } from "./use-session";

export interface SavedState<T> {
  /** Whether offline access is allowed at all, and until when. */
  access: OfflineAccess | null;
  records: T[];
  /** Oldest and newest refresh among the copies, epoch ms. */
  oldest: number | null;
  newest: number | null;
}

/**
 * This phone's saved copies of one kind, for the signed-in account and server,
 * read only while `active` (the lists turn it on when the register cannot be
 * reached). Reading saved copies sends nothing and queues nothing.
 */
export function useSavedRecords<K extends RecordKind>(
  kind: K,
  active: boolean,
): SavedState<K extends "owner" ? CachedOwner : CachedPet> {
  type T = K extends "owner" ? CachedOwner : CachedPet;
  const { scope } = useSession();
  const [state, setState] = useState<SavedState<T>>({
    access: null,
    records: [],
    oldest: null,
    newest: null,
  });

  useEffect(() => {
    if (!active || !scope) {
      setState({ access: null, records: [], oldest: null, newest: null });
      return;
    }
    let live = true;
    void savedRecords(scope, kind).then((saved) => {
      if (!live) return;
      const records = saved.records as T[];
      const times = records.map((r) => r.cachedAt);
      setState({
        access: saved.access,
        records,
        oldest: times.length ? Math.min(...times) : null,
        newest: times.length ? Math.max(...times) : null,
      });
    });
    return () => {
      live = false;
    };
  }, [kind, active, scope]);

  return state;
}

/** A plain, case-blind "contains", for filtering saved copies on the phone. */
export function mentions(query: string, ...fields: (string | null | undefined)[]): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return fields.some((field) => field?.toLowerCase().includes(needle));
}

/** "4 minutes ago", "3 hours ago", "2 days ago". */
export function ago(at: number, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((now - at) / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}
