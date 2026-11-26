import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import type { UserRole } from "@identipet/domain";
import {
  Banner,
  EmptyState,
  Field,
  List,
  ListRow,
  PageHeader,
  RegistrationBadge,
  SectionLabel,
  VaccinationBadge,
  useStyles,
} from "../components/ui";
import { fetchOwners, fetchPets } from "../api";
import { useBrowse, useDebounced, useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { rememberRecent } from "../recents";
import { SearchStart } from "../components/search-start";

/**
 * One box over both registers, as the console's /search is.
 *
 * It exists for the case the two tabs are bad at: knowing a name and not which
 * list it is in. "Aquino" is a household; "Bantay" is an animal; somebody on a
 * doorstep holding a vaccination card knows one of them and should not have to
 * decide which tab to try first.
 *
 * Five of each, like the web. A phone cannot show more without becoming the
 * list it is meant to save you from opening.
 *
 * The console's version also searches TAGS. This one does not: the device
 * endpoint behind tag lookup answers a code, not a prefix, and scanning the
 * collar — or typing its code on the Scan tab — is the path this app already
 * has for that. Listed here so the difference is a decision rather than an
 * omission somebody finds later.
 */

const PER_KIND = 5;

export function SearchScreen({
  baseUrl,
  role,
  onOpenPet,
  onOpenOwner,
  onGo,
}: {
  baseUrl: string;
  role: UserRole;
  onOpenPet: (id: string) => void;
  onOpenOwner: (id: string) => void;
  /** Quick links on the empty page: a tab, or the due list on the dashboard. */
  onGo?: (destination: "owners" | "pets" | "scan" | "due") => void;
}) {
  const styles = useStyles();
  const [query, setQuery] = useState("");
  const settled = useDebounced(query);
  const identity = useIdentity(baseUrl, role);

  const term = settled.trim();
  const { scope } = useSession();
  /*
    A search is remembered when one of its results is opened — not on every
    keystroke, which would fill the history with half-typed names.
  */
  const opened = (open: (id: string) => void) => (id: string) => {
    if (term.length >= 2) void rememberRecent(scope, "search", { text: term });
    open(id);
  };

  const owners = useBrowse(
    async () => fetchOwners({ q: term || undefined }, await identity()),
    [identity, term],
  );
  const pets = useBrowse(
    async () => fetchPets({ q: term || undefined }, await identity()),
    [identity, term],
  );

  const ownerRows = (owners.data?.rows ?? []).slice(0, PER_KIND);
  const petRows = (pets.data?.rows ?? []).slice(0, PER_KIND);
  const problem = owners.problem ?? pets.problem;

  return (
    <View style={{ gap: 16 }}>
      <PageHeader title="Search">Owners and pets at once, when you know a name.</PageHeader>

      <Field
        label="Search the register"
        value={query}
        onChangeText={setQuery}
        placeholder="A name, an address, a breed"
        autoCapitalize="none"
      />

      {term === "" ? (
        <SearchStart
          scope={scope}
          onSearch={setQuery}
          onGo={onGo}
          onOpenPet={onOpenPet}
          onOpenOwner={onOpenOwner}
        />
      ) : null}

      {problem && term !== "" ? (
        <Banner
          tone={problem.kind === "offline" ? "warn" : "bad"}
          title={problem.kind === "offline" ? "No connection" : "Refused"}
        >
          <Text style={styles.bodyText}>{problem.message}</Text>
        </Banner>
      ) : null}

      {term === "" ? null : (
        <>
          <View style={{ gap: 8 }}>
            <SectionLabel>Households</SectionLabel>
            {ownerRows.length === 0 ? (
              <EmptyState title="No households match" />
            ) : (
              <List>
                {ownerRows.map((owner, index) => (
                  <ListRow
                    key={owner.id}
                    first={index === 0}
                    icon="owners"
                    title={owner.name}
                    meta={[
                      owner.address ?? "No address recorded",
                      owner.hasHouseholdLocation ? "Location recorded" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    badges={<RegistrationBadge status={owner.registrationStatus} />}
                    onPress={() => opened(onOpenOwner)(owner.id)}
                  />
                ))}
              </List>
            )}
          </View>

          <View style={{ gap: 8 }}>
            <SectionLabel>Pets</SectionLabel>
            {petRows.length === 0 ? (
              <EmptyState title="No pets match" />
            ) : (
              <List>
                {petRows.map((pet, index) => (
                  <ListRow
                    key={pet.id}
                    first={index === 0}
                    icon="pets"
                    title={pet.name}
                    meta={`${[pet.breed, pet.age].filter(Boolean).join(" · ")}\nOwner: ${pet.ownerName}`}
                    badges={
                      <>
                        <RegistrationBadge status={pet.registrationStatus} />
                        <VaccinationBadge standing={pet.vaccination} />
                      </>
                    }
                    onPress={() => opened(onOpenPet)(pet.id)}
                  />
                ))}
              </List>
            )}
          </View>
        </>
      )}
    </View>
  );
}
