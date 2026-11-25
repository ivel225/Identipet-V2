import { useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import type { UserRole } from "@identipet/domain";
import { Banner, EmptyState, Field, Hint, List, ListRow, useStyles } from "../components/ui";
import { Pager } from "../components/list-filters";
import { fetchOwners } from "../api";
import { useBrowse, useDebounced, useIdentity } from "../use-register";
import { mentions, useSavedRecords } from "../use-saved-records";
import { sliceOfflinePage } from "../list-source";
import { ownerDrafts, useOutboxSnapshot } from "../local-records";
import { PetCaptureScreen } from "./PetCaptureScreen";

/**
 * Registering an animal against a household that is already in the register.
 *
 * The app could only ever record an animal as part of capturing its household,
 * because capture was the only way in. That is the right flow at a doorstep
 * nobody has visited before, and the wrong one for the far more common case —
 * a household already registered, turning up with a second dog.
 *
 * ## Why this step needs a connection and the capture flow does not
 *
 * An existing household is named by its server id, and finding that id means
 * asking the server. A household captured minutes ago is named by the
 * operation that will create it, which is a value this device minted itself.
 *
 * So this screen says so rather than failing quietly. The offline path is not
 * missing, it is the other one: capture the household and its animals
 * together, and let the queue reconcile them. Somebody standing in a dead spot
 * needs to be told which of the two doors is open, not shown a spinner.
 */
export function PetForHouseholdScreen({
  baseUrl,
  role,
  onDone,
}: {
  baseUrl: string;
  role: UserRole;
  /** Finished. Says what was saved, for the screen this returns to. */
  onDone: (summary: string | null) => void;
}) {
  const styles = useStyles();

  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const settled = useDebounced(query);
  useEffect(() => setPage(1), [settled]);

  const [chosen, setChosen] = useState<
    | { kind: "registered"; id: string; name: string }
    | { kind: "draft"; ref: string; name: string }
    | null
  >(null);

  const identity = useIdentity(baseUrl, role);

  const owners = useBrowse(
    async () => fetchOwners({ q: settled.trim() || undefined, page }, await identity()),
    [identity, settled, page],
  );

  const rows = owners.data?.rows ?? [];
  const offline = owners.problem?.kind === "offline";

  /*
    With no signal: the households saved on this phone, and the ones captured
    here that have not reached the office yet. A pending household is chosen by
    its local id; the animal is linked to it and sent after it.

    Every hook runs before the early return below. Calling these after it made
    choosing a household offline render fewer hooks than the render before,
    which React treats as a crash.
  */
  const saved = useSavedRecords("owner", offline);
  const outbox = useOutboxSnapshot();

  if (chosen) {
    return (
      <PetCaptureScreen
        baseUrl={baseUrl}
        role={role}
        owner={
          chosen.kind === "registered"
            ? { kind: "registered", id: chosen.id }
            : { kind: "draft", clientOperationId: chosen.ref }
        }
        householdName={chosen.name}
        onDone={(animals) => {
          setChosen(null);
          onDone(animals.length > 0 ? `${animals.join(", ")} saved to ${chosen.name}.` : null);
        }}
      />
    );
  }

  const drafts = ownerDrafts(outbox?.items ?? []).filter(
    (d) => !d.needsAttention && mentions(settled, d.name),
  );
  const savedRows = saved.records.filter((o) => mentions(settled, o.displayName, o.barangayName));
  const offlinePage = sliceOfflinePage(savedRows, page);

  return (
    <View style={{ gap: 12 }}>
      <Hint>Choose the household this animal belongs to.</Hint>

      <Field
        label="Find the household"
        value={query}
        onChangeText={setQuery}
        placeholder="Name or address"
        autoCapitalize="none"
      />

      {owners.problem ? (
        <Banner
          tone={owners.problem.kind === "offline" ? "warn" : "bad"}
          title={owners.problem.kind === "offline" ? "No connection" : "Refused"}
        >
          <Text style={styles.bodyText}>
            {owners.problem.kind === "offline"
              ? "No connection. Households saved on this phone and households captured here are listed below; others need a connection, or capture the household and its animals together from Home."
              : owners.problem.message}
          </Text>
        </Banner>
      ) : null}

      {drafts.length > 0 ? (
        <List title="Captured on this phone">
          {drafts.map((draft, index) => (
            <ListRow
              key={draft.localId}
              first={index === 0}
              title={draft.name}
              meta={draft.entityId ? "In the register" : "Not in the register yet"}
              onPress={() =>
                setChosen(
                  draft.entityId
                    ? { kind: "registered", id: draft.entityId, name: draft.name }
                    : { kind: "draft", ref: draft.localId, name: draft.name },
                )
              }
            />
          ))}
        </List>
      ) : null}

      {offline && savedRows.length > 0 ? (
        <>
          <List title="Saved on this phone">
            {offlinePage.rows.map((owner, index) => (
              <ListRow
                key={owner.id}
                first={index === 0}
                title={owner.displayName}
                meta={owner.barangayName ?? "Saved copy"}
                onPress={() =>
                  setChosen({ kind: "registered", id: owner.id, name: owner.displayName })
                }
              />
            ))}
          </List>

          <Text style={styles.hint}>
            {offlinePage.pageCount > 1
              ? `${offlinePage.total} match. Showing ${offlinePage.rows.length} on this page.`
              : `${offlinePage.total} saved on this phone.`}
          </Text>
          <Pager page={offlinePage.page} pageCount={offlinePage.pageCount} onPage={setPage} />
        </>
      ) : null}

      {owners.loading ? (
        <EmptyState title="Loading households…" />
      ) : offline ? null : rows.length === 0 ? (
        <EmptyState title="No households match">
          {settled ? "Try a shorter search." : "Capture the household first, from Home."}
        </EmptyState>
      ) : (
        <>
          <List>
            {rows.map((owner, index) => (
              <ListRow
                key={owner.id}
                first={index === 0}
                title={owner.name}
                meta={owner.address ?? "No address recorded"}
                onPress={() => setChosen({ kind: "registered", id: owner.id, name: owner.name })}
              />
            ))}
          </List>

          <Text style={styles.hint}>
            {owners.data && owners.data.pageCount > 1
              ? `${owners.data.total} match. Showing ${rows.length} on this page.`
              : `${owners.data?.total ?? rows.length} in the register.`}
          </Text>
          <Pager page={page} pageCount={owners.data?.pageCount ?? 1} onPage={setPage} />
        </>
      )}
    </View>
  );
}
