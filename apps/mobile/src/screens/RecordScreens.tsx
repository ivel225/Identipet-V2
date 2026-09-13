import { useState } from "react";
import { Linking, View } from "react-native";
import { VaccinationForm } from "../components/vaccination-form";
import { Text } from "../components/text";
import type { UserRole } from "@identipet/domain";
import {
  Banner,
  Button,
  Card,
  CardTitle,
  EmptyState,
  Hint,
  List,
  ListRow,
  PageHeader,
  RegistrationBadge,
  SectionLabel,
  VaccinationBadge,
  useStyles,
} from "../components/ui";
import { fetchOwner, fetchPet } from "../api";
import { useBrowse, useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { sessionCan } from "../auth";

/**
 * The two record screens the register's rows open.
 *
 * Both lists have carried a chevron on every row since the redesign, and until
 * now neither went anywhere — an affordance that promises a record and does
 * nothing is worse than a row with no affordance at all, because the second
 * one is at least honest.
 *
 * They are read-only. Editing a record is console work: it needs the archive,
 * the correction reasons and the audit trail that go with it, and a phone
 * screen that could change a verified record without them is not a smaller
 * version of that — it is a way around it.
 */

function Problem({ problem }: { problem: { kind: "refused" | "offline"; message: string } }) {
  const styles = useStyles();
  return (
    <Banner
      tone={problem.kind === "offline" ? "warn" : "bad"}
      title={problem.kind === "offline" ? "No connection" : "Not available"}
    >
      <Text style={styles.bodyText}>
        {problem.kind === "offline"
          ? "This record lives on the server. It will load when there is a signal."
          : problem.message}
      </Text>
    </Banner>
  );
}

export function PetRecordScreen({
  id,
  baseUrl,
  role,
  onOpenOwner,
}: {
  id: string;
  baseUrl: string;
  role: UserRole;
  onOpenOwner: (ownerId: string) => void;
}) {
  const identity = useIdentity(baseUrl, role);
  const pet = useBrowse(async () => fetchPet(id, await identity()), [identity, id]);
  const { session: petSession } = useSession();
  const canVaccinate = sessionCan(petSession, "manage_vaccinations");
  const [adding, setAdding] = useState(false);
  const [recorded, setRecorded] = useState<string | null>(null);

  if (pet.problem && !pet.data) return <Problem problem={pet.problem} />;
  if (!pet.data) return <EmptyState title="Loading the record…" />;

  const record = pet.data;

  return (
    <View style={{ gap: 16 }}>
      <PageHeader title={record.name}>
        {[record.breed, record.color, record.age].filter(Boolean).join(" · ")}
      </PageHeader>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <RegistrationBadge status={record.registrationStatus} />
        <VaccinationBadge standing={record.vaccination} />
      </View>

      <Card>
        <CardTitle>Animal</CardTitle>
        <Detail label="Species" value={record.species} />
        <Detail label="Sex" value={record.sex} />
        <Detail label="Breed" value={record.breed} />
        <Detail label="Colour" value={record.color} />
        <Detail label="Markings" value={record.markings} />
        <Detail label="Age" value={record.age} />
      </Card>

      <View style={{ gap: 8 }}>
        <SectionLabel>Household</SectionLabel>
        <List>
          <ListRow
            first
            icon="owners"
            title={record.ownerName}
            meta="Open the household record"
            onPress={() => onOpenOwner(record.ownerId)}
          />
        </List>
      </View>

      <View style={{ gap: 8 }}>
        <SectionLabel>Vaccinations</SectionLabel>

        {recorded ? (
          <Banner tone="ok" title="Vaccination recorded">
            <Text style={{ fontSize: 13 }}>{recorded}</Text>
          </Banner>
        ) : null}

        {/* The console's "Add vaccination", for staff who manage them. */}
        {canVaccinate && !adding ? (
          <Button
            label="Add vaccination"
            icon="pets"
            variant="secondary"
            onPress={() => {
              setRecorded(null);
              setAdding(true);
            }}
          />
        ) : null}

        {adding ? (
          <VaccinationForm
            petId={record.id}
            species={record.species}
            identity={identity}
            onCancel={() => setAdding(false)}
            onRecorded={(message) => {
              setAdding(false);
              setRecorded(message);
              pet.reload();
            }}
          />
        ) : null}

        {record.vaccinations.length === 0 ? (
          <Card>
            <Hint>No vaccinations recorded for this animal.</Hint>
          </Card>
        ) : (
          <List>
            {record.vaccinations.map((shot, index) => (
              <ListRow
                key={shot.id}
                first={index === 0}
                title={shot.vaccineName}
                meta={[
                  `Given ${shot.dateAdministered}`,
                  shot.nextDueDate ? `next due ${shot.nextDueDate}` : null,
                  shot.facility,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            ))}
          </List>
        )}
      </View>

      <View style={{ gap: 8 }}>
        <SectionLabel>Collar tags</SectionLabel>
        {record.tags.length === 0 ? (
          <Card>
            <Hint>No collar tag has been issued for this animal.</Hint>
          </Card>
        ) : (
          <List>
            {record.tags.map((tag, index) => (
              <ListRow
                key={tag.id}
                first={index === 0}
                icon="tags"
                title={tag.label}
                meta={`${tag.status}${tag.issuedAt ? ` · issued ${tag.issuedAt.slice(0, 10)}` : ""}`}
              />
            ))}
          </List>
        )}
      </View>

      {pet.problem ? <Problem problem={pet.problem} /> : null}
    </View>
  );
}

export function OwnerRecordScreen({
  id,
  baseUrl,
  role,
  onOpenPet,
  onShowOnMap,
  onRecordLocation,
  onAddPet,
}: {
  id: string;
  baseUrl: string;
  role: UserRole;
  onOpenPet: (petId: string) => void;
  /** Opens the Map tab centred on this household. */
  onShowOnMap: (ownerId: string) => void;
  /** Opens the location capture for this household. */
  onRecordLocation: (ownerId: string, householdName: string) => void;
  /** Registers an animal to this household — the console's "Add pet". */
  onAddPet: (ownerId: string, householdName: string) => void;
}) {
  const identity = useIdentity(baseUrl, role);
  const owner = useBrowse(async () => fetchOwner(id, await identity()), [identity, id]);
  const { session } = useSession();
  const canSeeExact = sessionCan(session, "view_exact_location");

  if (owner.problem && !owner.data) return <Problem problem={owner.problem} />;
  if (!owner.data) return <EmptyState title="Loading the record…" />;

  const record = owner.data;

  return (
    <View style={{ gap: 16 }}>
      <PageHeader title={record.name}>{record.address ?? "No address recorded"}</PageHeader>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <RegistrationBadge status={record.registrationStatus} />
      </View>

      <Card>
        <CardTitle>Contact</CardTitle>
        <Detail label="Contact number" value={record.contactNumber} />
        <Detail label="Email" value={record.email} />
        <Detail label="Barangay" value={record.barangayName} />

        {/*
          A phone can do something a browser on a desktop cannot: ring the
          number. It is the single most useful thing this screen offers
          somebody standing at the wrong door.
        */}
        {record.contactNumber ? (
          <Button
            label="Call this household"
            variant="secondary"
            onPress={() => {
              void Linking.openURL(`tel:${record.contactNumber!.replace(/[^+\d]/g, "")}`);
            }}
          />
        ) : null}
      </Card>

      {/*
        The console's "Add pet" on a household record: the animal is registered
        straight to this household, with no second search for it.
      */}
      <Button label="Add pet" icon="pets" onPress={() => onAddPet(record.id, record.name)} />

      <View style={{ gap: 8 }}>
        <SectionLabel>Animals</SectionLabel>
        {record.pets.length === 0 ? (
          <Card>
            <Hint>No animals are registered to this household.</Hint>
          </Card>
        ) : (
          <List>
            {record.pets.map((pet, index) => (
              <ListRow
                key={pet.id}
                first={index === 0}
                title={pet.name}
                meta={[pet.breed, pet.color, pet.age].filter(Boolean).join(" · ")}
                badges={
                  <>
                    <RegistrationBadge status={pet.registrationStatus} />
                    <VaccinationBadge standing={pet.vaccination} />
                  </>
                }
                onPress={() => onOpenPet(pet.id)}
              />
            ))}
          </List>
        )}
      </View>

      {/*
        The console's "Registered household location" section.

        "Show on the map" needs both a point and `view_exact_location`, the
        console's own two conditions: a button that opens a refusal is worse
        than no button. The coordinates are never on this record — the map asks
        the server for them by owner id.
      */}
      <View style={{ gap: 8 }}>
        <SectionLabel>Registered household location</SectionLabel>
        <Card>
          {record.hasHouseholdLocation ? (
            <>
              <Hint>A location has been recorded for this household.</Hint>
              {canSeeExact ? (
                <Button
                  label="Show on the map"
                  icon="map"
                  variant="secondary"
                  onPress={() => onShowOnMap(record.id)}
                />
              ) : (
                <Hint>Exact locations are shown only to staff entitled to them.</Hint>
              )}
            </>
          ) : (
            <>
              <Hint>
                No household location has been captured yet. Record it at the gate, with the
                household&apos;s agreement — it is saved on this phone and sent when there is a
                signal.
              </Hint>
              <Button
                label="Record location"
                icon="map"
                onPress={() => onRecordLocation(record.id, record.name)}
              />
            </>
          )}
        </Card>
      </View>

      {owner.problem ? <Problem problem={owner.problem} /> : null}
    </View>
  );
}

/** One labelled fact, as a record card lists them. */
function Detail({ label, value }: { label: string; value?: string | null }) {
  const styles = useStyles();

  return (
    <View style={{ marginTop: 10 }}>
      <Text style={styles.sectionLabel}>{label}</Text>
      {/* An em dash for absent, never an empty line that reads as a bug. */}
      <Text style={styles.listRowTitle}>{value && value.trim() !== "" ? value : "—"}</Text>
    </View>
  );
}
