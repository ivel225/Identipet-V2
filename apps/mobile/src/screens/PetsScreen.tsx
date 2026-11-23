import { beginAttempt, handOver } from "../perf";
import { useCallback, useState } from "react";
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
import { SavedCopyBadge, SyncBadge } from "../components/sync-badge";
import { fetchPets } from "../api";
import { useBrowse, useDebounced, useIdentity } from "../use-register";
import { ago, mentions, useSavedRecords } from "../use-saved-records";
import { petDrafts, unshown, useOutboxSnapshot } from "../local-records";
import { projectPet, saveCopies } from "../record-cache";
import { useSession } from "../use-session";

const SPECIES: { id: PetSpecies | "all"; label: string }[] = [
  { id: "all", label: "All species" },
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
  onRegister: () => void;
  onOpen: (id: string) => void;
}) {
  const styles = useStyles();
  const { scope } = useSession();

  const [query, setQuery] = useState("");
  const [species, setSpecies] = useState<PetSpecies | "all">("all");
  const settled = useDebounced(query);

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
        },
        await identity(),
      ),
    [identity, settled, species],
    { poll: true, onLoaded: keep },
  );

  const loaded = pets.data?.rows ?? [];
  const offline = pets.problem?.kind === "offline";
  const useSaved = offline && loaded.length === 0;
  const saved = useSavedRecords("pet", useSaved);
  const savedRows = saved.records.filter(
    (pet) =>
      (species === "all" || pet.species === species) &&
      mentions(settled, pet.name, pet.breed, pet.markings, pet.ownerDisplayName),
  );

  const outbox = useOutboxSnapshot();
  const drafts = unshown(petDrafts(outbox?.items ?? []), new Set(loaded.map((p) => p.id))).filter(
    (d) => (species === "all" || d.species === species) && mentions(settled, d.name, d.breed),
  );

  const accessBlocked = useSaved && saved.access !== null && !saved.access.allowed;

  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Pets">Registered animals in the pilot area.</PageHeader>

      <Button label="Register pet" onPress={onRegister} inline />

      <Field
        label="Search pets"
        value={query}
        onChangeText={setQuery}
        placeholder="Name, breed or markings"
        autoCapitalize="none"
      />

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Select label="Species" value={species} options={SPECIES} onChange={setSpecies} />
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
                ? ` Showing ${saved.records.length} saved copies — only part of the register. Refreshed ${ago(saved.newest!)}${saved.oldest !== saved.newest ? ` (oldest ${ago(saved.oldest!)})` : ""}.`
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
          <List title="Saved on this phone">
            {savedRows.map((pet, index) => (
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
        )
      ) : loaded.length === 0 ? (
        <EmptyState title="No pets match">
          {settled || species !== "all"
            ? "Try a shorter search, or clear the filters."
            : "Registered animals appear here once staff or field personnel add them."}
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
              ? `Showing ${loaded.length} of ${pets.data.total}. Narrow the search to see the rest.`
              : `${pets.data?.total ?? loaded.length} in the register.`}
          </Text>
        </>
      )}
    </View>
  );
}
