import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import { SUGGESTION_DELAY_MS, SUGGESTION_LIMIT, type UserRole } from "@identipet/domain";
import { Banner, EmptyState, Field, Hint, List, ListRow, useStyles } from "../components/ui";
import { PageFooter } from "../components/page-footer";
import { fetchOwners } from "../api";
import { useBrowse, useDebounced, useIdentity } from "../use-register";
import { mentions, useSavedRecords } from "../use-saved-records";
import { pageWithPhoneRecords } from "../list-source";
import { sortRecentSaved } from "../record-cache";
import { useListView } from "../use-list-view";
import { draftOpenTarget, ownerDrafts, unshown, useOutboxSnapshot } from "../local-records";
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

  // A new search starts again at page 1.
  const { query, setQuery, page, setPage } = useListView("household-picker", null);
  const settled = useDebounced(query, SUGGESTION_DELAY_MS);
  const trimmed = settled.trim();
  const suggesting = trimmed === "";

  const [chosen, setChosen] = useState<
    | { kind: "registered"; id: string; name: string }
    | { kind: "draft"; ref: string; name: string }
    | null
  >(null);

  const identity = useIdentity(baseUrl, role);

  const owners = useBrowse(
    async () => fetchOwners(suggesting ? { suggest: "1" } : { q: trimmed, page }, await identity()),
    [identity, trimmed, suggesting ? 1 : page],
  );

  const loadedRows = owners.data?.rows ?? [];
  const rows = suggesting ? loadedRows.slice(0, SUGGESTION_LIMIT) : loadedRows;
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

  const seenIds = new Set([
    ...rows.map((o) => o.id),
    ...(offline ? saved.records.map((o) => o.id) : []),
  ]);
  const drafts = unshown(ownerDrafts(outbox?.items ?? []), seenIds).filter(
    (d) => !d.needsAttention && mentions(settled, d.name, d.addressLine, d.barangayName),
  );
  const savedRows = sortRecentSaved(saved.records).filter((o) =>
    mentions(settled, o.displayName, o.barangayName),
  );
  // Offline: 10 most recent saved households when the box is empty; paged matches when typing.
  const offlinePage = pageWithPhoneRecords(
    drafts,
    suggesting ? savedRows.slice(0, SUGGESTION_LIMIT) : savedRows,
    suggesting ? 1 : page,
    suggesting ? Math.max(1, drafts.length + SUGGESTION_LIMIT) : undefined,
  );
  const draftRow = (draft: (typeof drafts)[number], first: boolean) => {
    const target = draftOpenTarget(draft);
    return (
      <ListRow
        key={draft.localId}
        first={first}
        title={draft.name}
        meta={draft.entityId ? "In the register" : "Saved on this phone, waiting to sync"}
        onPress={() =>
          setChosen(
            target.kind === "registered"
              ? { kind: "registered", id: target.id, name: draft.name }
              : { kind: "draft", ref: target.localId, name: draft.name },
          )
        }
      />
    );
  };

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

      {!offline && drafts.length > 0 ? (
        <List title="Captured on this phone">
          {drafts.map((draft, index) => draftRow(draft, index === 0))}
        </List>
      ) : null}

      {offline && offlinePage.total > 0 ? (
        <>
          <List title="On this phone">
            {offlinePage.rows.map((entry, index) =>
              entry.source === "phone" ? (
                draftRow(entry.row, index === 0)
              ) : (
                <ListRow
                  key={entry.row.id}
                  first={index === 0}
                  title={entry.row.displayName}
                  meta={entry.row.barangayName ?? "Saved copy"}
                  onPress={() =>
                    setChosen({
                      kind: "registered",
                      id: entry.row.id,
                      name: entry.row.displayName,
                    })
                  }
                />
              ),
            )}
          </List>

          {!suggesting ? (
            <PageFooter
              page={offlinePage.page}
              pageCount={offlinePage.pageCount}
              total={offlinePage.total}
              shown={offlinePage.rows.length}
              onPage={setPage}
              always
            />
          ) : (
            <Hint>
              Showing the 10 most recent saved households. Type to search all saved households.
            </Hint>
          )}
        </>
      ) : null}

      {owners.loading ? (
        <EmptyState title="Loading households…" />
      ) : offline ? (
        offlinePage.total === 0 ? (
          <EmptyState title="No saved household matches">
            {settled
              ? "Try a shorter search, or capture a new household from Home."
              : "Capture a household from Home, or connect to load registered households."}
          </EmptyState>
        ) : null
      ) : rows.length === 0 ? (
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

          {!suggesting ? (
            <PageFooter
              page={owners.data?.page ?? page}
              pageCount={owners.data?.pageCount ?? 1}
              total={owners.data?.total ?? rows.length}
              shown={rows.length}
              onPage={setPage}
              always
            />
          ) : (
            <Hint>Showing the 10 most recent households. Type to search all households.</Hint>
          )}
        </>
      )}
    </View>
  );
}
