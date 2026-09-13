import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import type { PetSpecies, RegistrationStatus, UserRole } from "@identipet/domain";
import {
  Banner,
  Button,
  EmptyState,
  Field,
  List,
  ListRow,
  PageHeader,
  RegistrationBadge,
  VaccinationBadge,
  useStyles,
} from "../components/ui";
import { Select } from "../components/select";
import { fetchPets } from "../api";
import { useBrowse, useDebounced, useIdentity } from "../use-register";

const SPECIES: { id: PetSpecies | "all"; label: string }[] = [
  { id: "all", label: "All species" },
  { id: "dog", label: "Dogs" },
  { id: "cat", label: "Cats" },
  { id: "other", label: "Other" },
];

const STATUSES: { id: RegistrationStatus | "all"; label: string }[] = [
  { id: "all", label: "Any status" },
  { id: "pending", label: "Pending" },
  { id: "verified", label: "Verified" },
  { id: "draft", label: "Draft" },
  { id: "rejected", label: "Rejected" },
];

/**
 * The register's animals, as /pets lists them in the browser.
 *
 * Read-only, deliberately. Registering an animal from a device goes through
 * the offline queue on the Capture tab, where a record survives the walk back
 * to signal; a form on this screen would be a second way in that silently
 * requires a connection.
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
  /** Opens the record behind a row — what the chevron has been promising. */
  onOpen: (id: string) => void;
}) {
  const styles = useStyles();

  const [query, setQuery] = useState("");
  const [species, setSpecies] = useState<PetSpecies | "all">("all");
  const [status, setStatus] = useState<RegistrationStatus | "all">("all");
  const settled = useDebounced(query);

  const identity = useIdentity(baseUrl, role);

  const pets = useBrowse(
    async () =>
      fetchPets(
        {
          q: settled.trim() || undefined,
          species: species === "all" ? undefined : species,
          status: status === "all" ? undefined : status,
        },
        await identity(),
      ),
    [identity, settled, species, status],
  );

  const rows = pets.data?.rows ?? [];

  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Pets">Registered animals in the pilot area.</PageHeader>

      {/*
        Unlike the owners button, this one does NOT open capture. An animal
        needs a household, and the common case here is a household already in
        the register — so it opens a chooser first. Capture remains the offline
        path, and the chooser says so when there is no signal.
      */}
      <Button label="Register pet" onPress={onRegister} inline />

      <Field
        label="Search pets"
        value={query}
        onChangeText={setQuery}
        placeholder="Name, breed or markings"
        autoCapitalize="none"
      />

      {/*
        Two dropdowns and a search, in one row, as the console's register pages
        carry. The search is live as you type — a phone should not make anybody
        reach for a button to see results — so this one re-runs the query
        instead, which is what it is for when the answer came back stale from a
        dead spot.
      */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Select label="Species" value={species} options={SPECIES} onChange={setSpecies} />
        <Select label="Status" value={status} options={STATUSES} onChange={setStatus} />
        <Button label="Search" onPress={pets.reload} inline compact />
      </View>

      {pets.problem ? (
        <Banner
          tone={pets.problem.kind === "offline" ? "warn" : "bad"}
          title={pets.problem.kind === "offline" ? "No connection" : "Refused"}
        >
          <Text style={styles.bodyText}>
            {pets.problem.message}
            {rows.length > 0 ? " Showing what was loaded last." : ""}
          </Text>
        </Banner>
      ) : null}

      {pets.loading ? (
        <EmptyState title="Loading the register…" />
      ) : rows.length === 0 ? (
        <EmptyState title="No pets match">
          {settled || species !== "all" || status !== "all"
            ? "Try a shorter search, or clear the filters."
            : "Registered animals appear here once staff or field personnel add them."}
        </EmptyState>
      ) : (
        <>
          <List>
            {rows.map((pet, index) => (
              <ListRow
                key={pet.id}
                first={index === 0}
                title={pet.name}
                meta={[
                  // Breed · colour · age, as the console's register lists it.
                  [pet.breed, pet.color, pet.age].filter(Boolean).join(" · "),
                  `Owner: ${pet.ownerName}`,
                ]
                  .filter(Boolean)
                  .join("\n")}
                badges={
                  <>
                    <RegistrationBadge status={pet.registrationStatus} />
                    <VaccinationBadge standing={pet.vaccination} />
                  </>
                }
                onPress={() => onOpen(pet.id)}
              />
            ))}
          </List>

          {/*
            The count, and what part of it is on screen. A phone showing
            twenty-five of six hundred with no way to tell is a phone that
            reports the register as much smaller than it is.
          */}
          <Text style={styles.hint}>
            {pets.data && pets.data.pageCount > 1
              ? `Showing ${rows.length} of ${pets.data.total}. Narrow the search to see the rest.`
              : `${pets.data?.total ?? rows.length} in the register.`}
          </Text>
        </>
      )}
    </View>
  );
}
