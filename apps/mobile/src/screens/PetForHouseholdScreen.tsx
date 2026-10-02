import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import type { UserRole } from "@identipet/domain";
import { Banner, EmptyState, Field, Hint, List, ListRow, useStyles } from "../components/ui";
import { fetchOwners } from "../api";
import { useBrowse, useDebounced, useIdentity } from "../use-register";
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
  const settled = useDebounced(query);
  const [chosen, setChosen] = useState<{ id: string; name: string } | null>(null);

  const identity = useIdentity(baseUrl, role);

  const owners = useBrowse(
    async () => fetchOwners({ q: settled.trim() || undefined }, await identity()),
    [identity, settled],
  );

  if (chosen) {
    return (
      <PetCaptureScreen
        baseUrl={baseUrl}
        role={role}
        owner={{ kind: "registered", id: chosen.id }}
        householdName={chosen.name}
        onDone={(animals) => {
          setChosen(null);
          onDone(animals.length > 0 ? `${animals.join(", ")} saved to ${chosen.name}.` : null);
        }}
      />
    );
  }

  const rows = owners.data?.rows ?? [];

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
              ? "Finding an existing household needs a connection. To work offline, capture the household and its animals together from Home."
              : owners.problem.message}
          </Text>
        </Banner>
      ) : null}

      {owners.loading ? (
        <EmptyState title="Loading households…" />
      ) : rows.length === 0 ? (
        <EmptyState title="No households match">
          {settled ? "Try a shorter search." : "Capture the household first, from Home."}
        </EmptyState>
      ) : (
        <List>
          {rows.map((owner, index) => (
            <ListRow
              key={owner.id}
              first={index === 0}
              title={owner.name}
              meta={owner.address ?? "No address recorded"}
              onPress={() => setChosen({ id: owner.id, name: owner.name })}
            />
          ))}
        </List>
      )}
    </View>
  );
}
