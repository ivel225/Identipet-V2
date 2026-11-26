import { beginAttempt, handOver } from "../perf";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import type { DeviceBrowsePage, DevicePetSummary, PetSpecies, UserRole } from "@identipet/domain";
import {
  Banner,
  Button,
  EmptyState,
  Field,
  List,
  ListRow,
  MissingInfo,
  PageHeader,
  RegistrationBadge,
  VaccinationBadge,
  useStyles,
} from "../components/ui";
import { Select } from "../components/select";
import {
  ListFilters,
  NO_FILTERS,
  Pager,
  useBarangayOptions,
  filtersActive,
  type ListFilterState,
} from "../components/list-filters";
import { SavedCopyBadge, SyncBadge } from "../components/sync-badge";
import { fetchPets } from "../api";
import { useBrowse, useDebounced, useIdentity } from "../use-register";
import { ago, mentions, useSavedRecords } from "../use-saved-records";
import { showSavedList, sliceOfflinePage } from "../list-source";
import { petDrafts, unshown, useOutboxSnapshot } from "../local-records";
import { projectPet, saveCopies } from "../record-cache";
import { viewerCan } from "../auth";
import { useSession } from "../use-session";

const SPECIES: { id: PetSpecies | "all"; label: string }[] = [
  { id: "all", label: "Any species" },
  { id: "dog", label: "Dogs" },
  { id: "cat", label: "Cats" },
  { id: "other", label: "Other" },
];

/**
 * The register's animals, plus animals captured on this phone and, with no
 * signal, the saved copies — same rules as the Owners list (see there).
 *
 * Read-only, deliberately. Registering an animal goes through the offline
 * queue on the Capture flow, where a record survives the walk back to signal.
 */
export function PetsScreen({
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

  const [query, setQuery] = useState("");
  const [species, setSpecies] = useState<PetSpecies | "all">("all");
  const [filters, setFilters] = useState<ListFilterState>(NO_FILTERS);
  const [page, setPage] = useState(1);
  const settled = useDebounced(query);
  // A new search or filter starts again at the first page.
  useEffect(() => setPage(1), [settled, species, filters]);

  const identity = useIdentity(baseUrl, role);

  const keep = useCallback(
    (data: DeviceBrowsePage<DevicePetSummary>, generation: number) => {
      if (!scope) return;
      const at = Date.now();
      void saveCopies(
        scope,
        data.rows.slice(0, 10).map((row) => projectPet(row, at, "recent")),
        { generation },
      );
    },
    [scope],
  );

  const pets = useBrowse(
    async () =>
      fetchPets(
        {
          q: settled.trim() || undefined,
          species: species === "all" ? undefined : species,
          barangay: filters.barangay || undefined,
          status: filters.status === "all" ? undefined : filters.status,
          page,
        },
        await identity(),
      ),
    [identity, settled, species, filters, page],
    { poll: true, onLoaded: keep },
  );

  const loaded = pets.data?.rows ?? [];
  const offline = pets.problem?.kind === "offline";
  /*
    With no signal, the phone's saved copy of the whole register is the list,
    even if a page was already open: that page is one stale page of results.
    It stays on screen only when nothing has been saved on this phone yet.
  */
  const saved = useSavedRecords("pet", offline);
  const useSaved = showSavedList(offline, saved.records.length, loaded.length);
  const savedRows = saved.records.filter(
    (pet) =>
      (species === "all" || pet.species === species) &&
      (filters.status === "all" || pet.registrationStatus === filters.status) &&
      (!filters.barangay || pet.packBarangayId === filters.barangay) &&
      mentions(settled, pet.name, pet.breed, pet.markings, pet.ownerDisplayName),
  );
  const offlinePage = sliceOfflinePage(savedRows, page);

  const outbox = useOutboxSnapshot();
  const drafts = unshown(petDrafts(outbox?.items ?? []), new Set(loaded.map((p) => p.id))).filter(
    (d) => (species === "all" || d.species === species) && mentions(settled, d.name, d.breed),
  );

  const accessBlocked = useSaved && saved.access !== null && !saved.access.allowed;
  // Offline, the barangays of the saved field-visit copies stand in for the list.
  const savedOwners = useSavedRecords("owner", offline);
  const savedPacks = new Set(saved.records.map((pet) => pet.packBarangayId).filter(Boolean));
  const barangays = useBarangayOptions(
    identity,
    savedOwners.records
      .filter((owner) => owner.barangayId && owner.barangayName && savedPacks.has(owner.barangayId))
      .map((owner) => ({ id: owner.barangayId!, name: owner.barangayName! })),
  );

  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Pets">Registered animals in the pilot area.</PageHeader>

      {canRegister && onRegister ? (
        <Button label="Register pet" onPress={onRegister} inline />
      ) : null}

      <Field
        label="Search pets"
        value={query}
        onChangeText={setQuery}
        placeholder="Name, breed or markings"
        autoCapitalize="none"
      />

      <ListFilters
        state={filters}
        onChange={setFilters}
        barangays={barangays}
        leading={<Select label="Species" value={species} options={SPECIES} onChange={setSpecies} />}
        leadingActive={species !== "all"}
        onClearLeading={() => setSpecies("all")}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Button label="Refresh" onPress={pets.reload} inline compact />
      </View>

      {pets.problem ? (
        <Banner
          tone={pets.problem.kind === "offline" ? "warn" : "bad"}
          title={pets.problem.kind === "offline" ? "No connection" : "Refused"}
        >
          <Text style={styles.bodyText}>
            {pets.problem.message}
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

      {drafts.length > 0 ? (
        <List title="Captured on this phone">
          {drafts.map((draft, index) => (
            <ListRow
              key={draft.localId}
              first={index === 0}
              title={draft.name}
              meta={[draft.breed, draft.ownerName ? `Owner: ${draft.ownerName}` : null]
                .filter(Boolean)
                .join("\n")}
              badges={<SyncBadge state={draft.state} needsAttention={draft.needsAttention} />}
              onPress={draft.entityId ? () => onOpen(draft.entityId!) : undefined}
            />
          ))}
        </List>
      ) : null}

      {pets.loading ? (
        <EmptyState title="Loading the register…" />
      ) : useSaved ? (
        accessBlocked ? null : saved.records.length === 0 ? (
          <EmptyState title="Nothing saved on this phone">
            Records opened or prepared while online are kept here, encrypted, for seven days.
          </EmptyState>
        ) : savedRows.length === 0 ? (
          <EmptyState title="No saved animal matches">
            The search found nothing among the copies on this phone. The register itself may still
            have it.
          </EmptyState>
        ) : (
          <>
            <List title="Saved on this phone">
              {offlinePage.rows.map((pet, index) => (
                <ListRow
                  key={pet.id}
                  first={index === 0}
                  title={pet.name}
                  meta={[
                    [pet.breed, pet.color, pet.age].filter(Boolean).join(" · "),
                    `Owner: ${pet.ownerDisplayName}`,
                  ]
                    .filter(Boolean)
                    .join("\n")}
                  badges={
                    <>
                      <VaccinationBadge standing={pet.vaccination} />
                      <SavedCopyBadge label={`Saved copy · ${ago(pet.cachedAt)}`} />
                    </>
                  }
                  onPress={() => onOpen(pet.id)}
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
        )
      ) : loaded.length === 0 ? (
        <EmptyState title="No pets match">
          {settled || filtersActive(filters, species !== "all")
            ? "Try a shorter search, or clear the filters."
            : "Registered animals appear here once staff add them."}
        </EmptyState>
      ) : (
        <>
          <List>
            {loaded.map((pet, index) => (
              <ListRow
                key={pet.id}
                first={index === 0}
                title={pet.name}
                meta={[
                  [pet.breed, pet.color, pet.age].filter(Boolean).join(" · "),
                  `Owner: ${pet.ownerName}`,
                ]
                  .filter(Boolean)
                  .join("\n")}
                badges={
                  <>
                    <RegistrationBadge status={pet.registrationStatus} />
                    <VaccinationBadge standing={pet.vaccination} />
                    <MissingInfo items={pet.missing} />
                  </>
                }
                onPress={() => {
                  const attempt = beginAttempt("open_pet");
                  if (attempt) handOver(pet.id, attempt);
                  onOpen(pet.id);
                }}
              />
            ))}
          </List>

          <Text style={styles.hint}>
            {pets.data && pets.data.pageCount > 1
              ? `${pets.data.total} match. Showing ${loaded.length} on this page.`
              : `${pets.data?.total ?? loaded.length} in the register.`}
          </Text>
          <Pager page={page} pageCount={pets.data?.pageCount ?? 1} onPage={setPage} />
        </>
      )}
    </View>
  );
}
