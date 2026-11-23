import { useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import type { RegistrationStatus } from "@identipet/domain";
import { Button, useStyles } from "./ui";
import { Select } from "./select";
import { fetchBarangayList, type RequestIdentity } from "../api";

/**
 * The filters the Pets and Owners lists share, in the same order and words.
 *
 * Both lists had their own: Pets a species dropdown, Owners nothing but the
 * search box, though the server already filters both by barangay and by
 * registration status. One component keeps them the same, here and on the
 * console. "Clear filters" appears only when something is set.
 */

export type StatusFilter = RegistrationStatus | "all";

export const STATUS_OPTIONS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "Any status" },
  { id: "verified", label: "Verified" },
  { id: "pending", label: "Pending" },
  { id: "draft", label: "Draft" },
  { id: "rejected", label: "Rejected" },
];

export interface ListFilterState {
  barangay: string; // "" = any
  status: StatusFilter;
}

export const NO_FILTERS: ListFilterState = { barangay: "", status: "all" };

export function filtersActive(state: ListFilterState, extra = false): boolean {
  return extra || state.barangay !== "" || state.status !== "all";
}

/** The barangay list, from the server; with no signal, from what the caller knows. */
export function useBarangayOptions(
  identity: () => Promise<RequestIdentity>,
  fallback: { id: string; name: string }[] = [],
): { id: string; label: string }[] {
  const [rows, setRows] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    let live = true;
    void (async () => {
      const result = await fetchBarangayList(await identity());
      if (live && result.kind === "ok") setRows(result.data.rows);
    })();
    return () => {
      live = false;
    };
  }, [identity]);
  const source = rows.length > 0 ? rows : fallback;
  const unique = new Map(source.map((row) => [row.id, row.name]));
  return [...unique.entries()]
    .map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function ListFilters({
  state,
  onChange,
  barangays,
  leading,
  leadingActive = false,
  onClearLeading,
}: {
  state: ListFilterState;
  onChange: (next: ListFilterState) => void;
  barangays: { id: string; label: string }[];
  /** A list-specific filter shown first (Pets: species). */
  leading?: React.ReactNode;
  leadingActive?: boolean;
  onClearLeading?: () => void;
}) {
  const styles = useStyles();
  const active = filtersActive(state, leadingActive);
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {leading}
        <Select
          label="Barangay"
          value={state.barangay}
          options={[{ id: "", label: "Any barangay" }, ...barangays]}
          onChange={(barangay) => onChange({ ...state, barangay })}
        />
        <Select
          label="Status"
          value={state.status}
          options={STATUS_OPTIONS}
          onChange={(status) => onChange({ ...state, status })}
        />
      </View>
      {active ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={styles.hint}>Filtered.</Text>
          <Button
            label="Clear filters"
            variant="secondary"
            inline
            compact
            onPress={() => {
              onChange(NO_FILTERS);
              onClearLeading?.();
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Previous / Next for a paged list, with where it is. Hidden for one page. */
export function Pager({
  page,
  pageCount,
  onPage,
}: {
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
}) {
  const styles = useStyles();
  if (pageCount <= 1) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Button
        label="Previous"
        variant="secondary"
        inline
        compact
        disabled={page <= 1}
        onPress={() => onPage(page - 1)}
      />
      <Text style={styles.hint}>{`Page ${page} of ${pageCount}`}</Text>
      <Button
        label="Next"
        variant="secondary"
        inline
        compact
        disabled={page >= pageCount}
        onPress={() => onPage(page + 1)}
      />
    </View>
  );
}
