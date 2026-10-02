import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import type { DeviceOwnerSummary, UserRole } from "@identipet/domain";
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
  useStyles,
} from "../components/ui";
import { fetchOwners } from "../api";
import { useBrowse, useDebounced, useIdentity } from "../use-register";
import { mentions, useSavedRecords } from "../use-saved-records";

/**
 * The register's households, as /owners lists them in the browser.
 *
 * What this screen shows and what it does NOT show are both deliberate. A
 * field officer at a doorstep needs to know whether this household is already
 * registered and what its address says — so the name, the address line and the
 * status are here.
 *
 * The contact number, the email and the household's coordinates are not. The
 * first two because no screen in this app renders them, and sending data a
 * device does not display is how a lost phone ends up holding more than anyone
 * intended. The coordinates because they are not in this shape at all: they
 * come from a database function that re-checks entitlement on every call, and
 * the only screen that asks for them is the map.
 */
export function OwnersScreen({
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
  const settled = useDebounced(query);

  const identity = useIdentity(baseUrl, role);

  const owners = useBrowse(
    async () => fetchOwners({ q: settled.trim() || undefined }, await identity()),
    [identity, settled],
  );

  const loaded = owners.data?.rows ?? [];

  // As on Pets: with no signal, the households this phone saved.
  const offline = owners.problem?.kind === "offline";
  const saved = useSavedRecords<DeviceOwnerSummary>("owner", offline && loaded.length === 0).filter(
    (owner) => mentions(settled, owner.name, owner.address),
  );
  const fromSaved = loaded.length === 0 && saved.length > 0;
  const rows = fromSaved ? saved : loaded;

  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Owners">Registered households in the pilot area.</PageHeader>

      {/*
        The register's own page has this button and so does this one. It opens
        the capture flow, which is the only way a household enters the register
        from a phone — and works with no connection at all.
      */}
      <Button label="Register owner" onPress={onRegister} inline />

      <Field
        label="Search owners"
        value={query}
        onChangeText={setQuery}
        placeholder="Name or address"
        autoCapitalize="none"
      />

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Button label="Search" onPress={owners.reload} inline compact />
      </View>

      {owners.problem ? (
        <Banner
          tone={owners.problem.kind === "offline" ? "warn" : "bad"}
          title={owners.problem.kind === "offline" ? "No connection" : "Refused"}
        >
          <Text style={styles.bodyText}>
            {owners.problem.message}
            {fromSaved
              ? " Showing the records saved on this phone."
              : rows.length > 0
                ? " Showing what was loaded last."
                : ""}
          </Text>
        </Banner>
      ) : null}

      {owners.loading ? (
        <EmptyState title="Loading the register…" />
      ) : rows.length === 0 && offline ? (
        <EmptyState title="Nothing saved on this phone">
          Records opened while online are kept here, encrypted, for seven days.
        </EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState title="No households match">
          {settled
            ? "Try a shorter search."
            : "Registered households appear here once staff or field personnel add them."}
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

          <Text style={styles.hint}>
            {fromSaved
              ? `${rows.length} saved on this phone — not the whole register.`
              : owners.data && owners.data.pageCount > 1
                ? `Showing ${rows.length} of ${owners.data.total}. Narrow the search to see the rest.`
                : `${owners.data?.total ?? rows.length} in the register.`}
          </Text>
        </>
      )}
    </View>
  );
}
