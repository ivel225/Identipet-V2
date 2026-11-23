import { useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import { Button, Chip, Hint, List, ListRow, SectionLabel, useStyles } from "./ui";
import { clearRecents, recentEntries, type RecentEntry, type RecentKind } from "../recents";
import { savedRecords, type CachedOwner, type CachedPet } from "../record-cache";
import { ago } from "../use-saved-records";
import type { StaffScope } from "../scope";

/**
 * What a search page shows before anything is typed.
 *
 * It used to show a box and two default lists. Field staff asked for a place
 * to start: the searches they ran last (tap to run again), the places they go
 * most, and the records they opened recently — the last from the copies this
 * phone already keeps, encrypted, so nothing new is stored for it.
 */
export function RecentChips({
  scope,
  kind,
  title,
  onPick,
  refreshKey,
  showWhen = false,
  emptyText,
}: {
  scope: StaffScope | null;
  kind: RecentKind;
  title: string;
  onPick: (entry: RecentEntry) => void;
  /** Changes when the caller knows the list changed. */
  refreshKey?: unknown;
  /** Add when each entry was made ("5 minutes ago"). */
  showWhen?: boolean;
  /** Said when there is nothing yet, as the console does ("No recent searches."). */
  emptyText: string;
}) {
  const styles = useStyles();
  const [entries, setEntries] = useState<RecentEntry[] | null>(null);
  useEffect(() => {
    let live = true;
    void recentEntries(scope, kind).then((next) => live && setEntries(next));
    return () => {
      live = false;
    };
  }, [scope, kind, refreshKey]);

  // Nothing drawn until read, so an empty history does not flash on a full one.
  if (entries === null) return null;
  if (entries.length === 0) {
    return (
      <View style={{ gap: 8 }}>
        <SectionLabel>{title}</SectionLabel>
        <Text style={styles.hint}>{emptyText}</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <SectionLabel>{title}</SectionLabel>
        <Button
          label="Clear"
          variant="secondary"
          inline
          compact
          onPress={() => {
            void clearRecents(scope, kind).then(() => setEntries([]));
          }}
        />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {entries.map((entry) => (
          <Chip
            key={`${entry.text}-${entry.at}`}
            label={[entry.text, entry.outcome, showWhen ? ago(entry.at) : undefined]
              .filter(Boolean)
              .join(" · ")}
            active={false}
            onPress={() => onPick(entry)}
            accessibilityLabel={`Again: ${entry.text}`}
          />
        ))}
      </View>
      <Text style={styles.hint}>Kept on this phone for your account only.</Text>
    </View>
  );
}

export function SearchStart({
  scope,
  onSearch,
  onGo,
  onOpenPet,
  onOpenOwner,
}: {
  scope: StaffScope | null;
  onSearch: (term: string) => void;
  onGo?: (destination: "owners" | "pets" | "scan" | "due") => void;
  onOpenPet: (id: string) => void;
  onOpenOwner: (id: string) => void;
}) {
  const [recentOwners, setRecentOwners] = useState<CachedOwner[]>([]);
  const [recentPets, setRecentPets] = useState<CachedPet[]>([]);
  useEffect(() => {
    if (!scope) return;
    let live = true;
    void (async () => {
      const [owners, pets] = await Promise.all([
        savedRecords(scope, "owner"),
        savedRecords(scope, "pet"),
      ]);
      if (!live) return;
      // Opened recently, newest first — not the prepared field-visit copies.
      setRecentOwners(owners.records.filter((r) => r.origin === "recent").slice(0, 4));
      setRecentPets(pets.records.filter((r) => r.origin === "recent").slice(0, 4));
    })();
    return () => {
      live = false;
    };
  }, [scope]);

  return (
    <View style={{ gap: 16 }}>
      <RecentChips
        scope={scope}
        kind="search"
        title="Recent searches"
        emptyText="No recent searches."
        onPick={(entry) => onSearch(entry.text)}
      />

      {onGo ? (
        <View style={{ gap: 8 }}>
          <SectionLabel>Go to</SectionLabel>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Chip label="Owners" active={false} onPress={() => onGo("owners")} />
            <Chip label="Pets" active={false} onPress={() => onGo("pets")} />
            <Chip label="Scan a tag" active={false} onPress={() => onGo("scan")} />
            <Chip label="Vaccinations due" active={false} onPress={() => onGo("due")} />
          </View>
        </View>
      ) : null}

      {recentOwners.length + recentPets.length > 0 ? (
        <View style={{ gap: 8 }}>
          <SectionLabel>Recently opened</SectionLabel>
          <List>
            {[...recentOwners, ...recentPets]
              .sort((a, b) => b.cachedAt - a.cachedAt)
              .slice(0, 6)
              .map((record, index) => (
                <ListRow
                  key={`${record.kind}-${record.id}`}
                  first={index === 0}
                  icon={record.kind === "owner" ? "owners" : "pets"}
                  title={record.kind === "owner" ? record.displayName : record.name}
                  meta={
                    record.kind === "owner"
                      ? (record.barangayName ?? "Household")
                      : `Owner: ${record.ownerDisplayName}`
                  }
                  onPress={() =>
                    record.kind === "owner" ? onOpenOwner(record.id) : onOpenPet(record.id)
                  }
                />
              ))}
          </List>
        </View>
      ) : (
        <Hint>
          Search by a name, an address or a breed. Results show households and pets together.
        </Hint>
      )}
    </View>
  );
}
