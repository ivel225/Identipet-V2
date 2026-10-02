import { useEffect, useState } from "react";
import { savedRecords, type RecordKind } from "./record-cache";

/**
 * This phone's saved copies of one kind, read only while `active` — the lists
 * turn it on when the register cannot be reached and nothing was loaded.
 */
export function useSavedRecords<T>(kind: RecordKind, active: boolean): T[] {
  const [records, setRecords] = useState<T[]>([]);

  useEffect(() => {
    if (!active) {
      setRecords([]);
      return;
    }
    let live = true;
    void savedRecords<T>(kind).then((saved) => {
      if (live) setRecords(saved.map((entry) => entry.data));
    });
    return () => {
      live = false;
    };
  }, [kind, active]);

  return records;
}

/** A plain, case-blind "contains", for filtering saved copies on the phone. */
export function mentions(query: string, ...fields: (string | null | undefined)[]): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return fields.some((field) => field?.toLowerCase().includes(needle));
}
