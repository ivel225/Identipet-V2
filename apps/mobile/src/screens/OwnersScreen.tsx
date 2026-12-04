import { useCallback, useRef } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import type { DeviceBrowsePage, DeviceOwnerSummary, UserRole } from "@identipet/domain";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  Field,
  List,
  ListRow,
  MissingInfo,
  PageHeader,
  RegistrationBadge,
  useStyles,
} from "../components/ui";
import { RegisterStatusHint } from "../components/register-status-hint";
import {
  ListFilters,
  NO_FILTERS,
  useBarangayOptions,
  filtersActive,
  type ListFilterState,
} from "../components/list-filters";
import { PageFooter } from "../components/page-footer";
import { SavedCopyBadge, SyncBadge } from "../components/sync-badge";
import { fetchOwners } from "../api";
import { useBrowse, useDebounced, useIdentity } from "../use-register";
import { ago, mentions, useSavedRecords } from "../use-saved-records";
import { pageWithPhoneRecords, showSavedList } from "../list-source";
import { useListView } from "../use-list-view";
import { draftOpenId, ownerDrafts, unshown, useOutboxSnapshot } from "../local-records";
import { projectOwner, saveCopies } from "../record-cache";
import { viewerCan } from "../auth";
import { useSession } from "../use-session";

/**
 * The register's households, as /owners lists them in the browser, plus the
 * households captured on this phone and, with no signal, the saved copies.
 *
 * What this screen shows and what it does NOT show are both deliberate. The
 * contact number, the email and the household's coordinates are not here: no
 * screen in this app renders them from a list, and sending or saving data a
 * device does not display is how a lost phone ends up holding more than anyone
 * intended.
 *
 * ## Online
 *
 * The list re-reads itself every 30 seconds while it stays open (backing off
 * while reads fail) and after every sync that lands records, so a household
 * another officer adds appears without anybody pulling to refresh. Rows read
 * are saved, allowlisted (record-cache.ts), for offline use.
 *
 * ## Offline
 *
 * Saved copies and this phone's drafts, searched on the phone. Each copy says
 * when it was refreshed; the list says it is part of the register only. "No
 * match" and "nothing saved" are different messages. Reading saved copies
 * queues nothing.
 */
export function OwnersScreen({
  baseUrl,
  role,
  onRegister,
  onOpen,
}: {
  baseUrl: string;
  role: UserRole;
  onRegister?: () => void;
  onOpen: (id: string) => void;
}) {
  const styles = useStyles();
  const { scope, session } = useSession();
  const canRegister = viewerCan(session, role, "register_records");

  /*
    A new search or filter starts again at page 1 (useListView). Opening a
    household and coming Back returns to the same search, filters and page.
  */
  const { query, setQuery, filters, setFilters, page, setPage } = useListView<ListFilterState>(
    "owners",
    NO_FILTERS,
  );
  const settled = useDebounced(query);

  const identity = useIdentity(baseUrl, role);

  const keep = useCallback(
    (data: DeviceBrowsePage<DeviceOwnerSummary>, generation: number) => {
      if (!scope) return;
      const at = Date.now();
      void saveCopies(
        scope,
        data.rows.slice(0, 10).map((row) => projectOwner(row, at, "recent")),
        { generation },
      );
    },
    [scope],
  );

  /*
    Which search a page of results answers. A new search or filter keeps the
    last results on screen while it loads (useBrowse), and their total is not
    this search's total: the footer shows it only for the search it counts.
    Another page of the SAME search keeps it, because it is still right.
  */
  const searchKey = JSON.stringify([settled.trim(), filters.barangay, filters.status]);
  const answered = useRef(new WeakMap<object, string>());

  const owners = useBrowse(
    async () => {
      const result = await fetchOwners(
        {
          q: settled.trim() || undefined,
          barangay: filters.barangay || undefined,
          status: filters.status === "all" ? undefined : filters.status,
          page,
        },
        await identity(),
      );
      if (result.kind === "ok") answered.current.set(result.data, searchKey);
      return result;
    },
    [identity, settled, filters, page],
    { poll: true, onLoaded: keep },
  );
  const totalIsCurrent = owners.data !== null && answered.current.get(owners.data) === searchKey;

  const loaded = owners.data?.rows ?? [];
  const offline = owners.problem?.kind === "offline";
  /*
    With no signal, the phone's saved copy of the whole register is the list,
    even if a page was already open: that page is one stale page of results.
    It stays on screen only when nothing has been saved on this phone yet.
  */
  const saved = useSavedRecords("owner", offline);
  const useSaved = showSavedList(offline, saved.records.length, loaded.length);
  const savedRows = saved.records.filter(
    (owner) =>
      (filters.status === "all" || owner.registrationStatus === filters.status) &&
      (!filters.barangay || owner.barangayId === filters.barangay) &&
      mentions(settled, owner.displayName, owner.barangayName),
  );

  const outbox = useOutboxSnapshot();
  const seenIds = new Set([
    ...loaded.map((o) => o.id),
    ...(useSaved ? saved.records.map((o) => o.id) : []),
  ]);
  const drafts = unshown(ownerDrafts(outbox?.items ?? []), seenIds).filter(
    (d) =>
      (!filters.barangay || d.barangayId === filters.barangay) &&
      mentions(settled, d.name, d.addressLine, d.barangayName),
  );

  const accessBlocked = useSaved && saved.access !== null && !saved.access.allowed;
  /*
    Offline, households captured on this phone and the saved copies are one
    numbered list: the waiting ones first, and both counted in the total and
    the page numbers. Saved copies stay hidden when access has lapsed; this
    phone's own captures do not.
  */
  const offlinePage = pageWithPhoneRecords(drafts, accessBlocked ? [] : savedRows, page);
  const draftRow = (draft: (typeof drafts)[number], first: boolean) => (
    <ListRow
      key={draft.localId}
      first={first}
      title={draft.name}
      meta={draft.entityId ? "In the register" : "Saved on this phone, waiting to sync"}
      badges={
        <>
          <SyncBadge state={draft.state} needsAttention={draft.needsAttention} />
          {draft.editedAt && draft.state !== "synced" ? (
            <Badge tone="info" mark="ring">
              Edited, waiting to sync
            </Badge>
          ) : null}
        </>
      }
      onPress={() => onOpen(draftOpenId(draft))}
    />
  );
  // Offline, the barangays of the saved households stand in for the list.
  const barangays = useBarangayOptions(
    identity,
    saved.records
      .filter((owner) => owner.barangayId && owner.barangayName)
      .map((owner) => ({ id: owner.barangayId!, name: owner.barangayName! })),
  );

  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Owners">Registered households in the pilot area.</PageHeader>

      {canRegister && onRegister ? (
        <Button label="Register owner" onPress={onRegister} inline />
      ) : null}

      <Field
        label="Search owners"
        value={query}
        onChangeText={setQuery}
        placeholder={useSaved ? "Name or barangay" : "Name or address"}
        autoCapitalize="none"
      />

      <ListFilters state={filters} onChange={setFilters} barangays={barangays} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Button label="Refresh" onPress={owners.reload} inline compact />
      </View>

      {owners.problem ? (
        <Banner
          tone={owners.problem.kind === "offline" ? "warn" : "bad"}
          title={owners.problem.kind === "offline" ? "No connection" : "Refused"}
        >
          <Text style={styles.bodyText}>
            {owners.problem.message}
            {accessBlocked
              ? " Saved copies are hidden: this account has not been checked online for seven days. Connect to continue."
              : useSaved && saved.records.length > 0
                ? ` Showing the ${saved.records.length} records saved on this phone. Updated ${ago(saved.newest!)}${saved.oldest !== saved.newest ? ` (oldest ${ago(saved.oldest!)})` : ""}.`
                : loaded.length > 0
                  ? " Showing what was loaded last."
                  : ""}
          </Text>
        </Banner>
      ) : null}

      {!useSaved && drafts.length > 0 ? (
        <List title="Captured on this phone">
          {drafts.map((draft, index) => draftRow(draft, index === 0))}
        </List>
      ) : null}

      {owners.loading ? (
        <EmptyState title="Loading the register…" />
      ) : useSaved ? (
        offlinePage.total === 0 ? (
          accessBlocked ? null : saved.records.length === 0 ? (
            <EmptyState title="Nothing saved on this phone">
              Records opened or prepared while online are kept here, encrypted, for seven days.
            </EmptyState>
          ) : (
            <EmptyState title="No saved household matches">
              The search found nothing among the copies on this phone. The register itself may still
              have it.
            </EmptyState>
          )
        ) : (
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
                    meta={entry.row.barangayName ?? "Barangay not saved"}
                    badges={
                      <>
                        <RegistrationBadge status={entry.row.registrationStatus} />
                        <SavedCopyBadge label={`Saved copy · ${ago(entry.row.cachedAt)}`} />
                      </>
                    }
                    onPress={() => onOpen(entry.row.id)}
                  />
                ),
              )}
            </List>

            <PageFooter
              page={offlinePage.page}
              pageCount={offlinePage.pageCount}
              total={offlinePage.total}
              shown={offlinePage.rows.length}
              onPage={setPage}
              always
              note={drafts.length > 0 ? `${drafts.length} waiting to sync` : null}
            />
          </>
        )
      ) : loaded.length === 0 ? (
        <EmptyState title="No households match">
          {settled || filtersActive(filters)
            ? "Try a shorter search, or clear the filters."
            : "Registered households appear here once staff add them."}
        </EmptyState>
      ) : (
        <>
          <List>
            {loaded.map((owner, index) => (
              <ListRow
                key={owner.id}
                first={index === 0}
                title={owner.name}
                meta={[
                  owner.address ?? "No address recorded",
                  owner.hasHouseholdLocation ? "Location recorded" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                badges={
                  <>
                    <RegistrationBadge status={owner.registrationStatus} />
                    <MissingInfo items={owner.missing} />
                  </>
                }
                onPress={() => onOpen(owner.id)}
              />
            ))}
          </List>

          {totalIsCurrent ? (
            <PageFooter
              page={owners.data?.page ?? page}
              pageCount={owners.data?.pageCount ?? 1}
              total={owners.data?.total ?? loaded.length}
              shown={loaded.length}
              onPage={setPage}
              always
              note={
                drafts.length > 0 ? `plus ${drafts.length} on this phone, waiting to sync` : null
              }
            />
          ) : owners.problem ? null : (
            <Text style={styles.hint} accessibilityLiveRegion="polite">
              Counting the matching households…
            </Text>
          )}
        </>
      )}

      {scope ? <RegisterStatusHint scope={scope} refreshKey={loaded.length} /> : null}
    </View>
  );
}
