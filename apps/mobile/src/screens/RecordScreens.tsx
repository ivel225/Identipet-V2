import { Linking, View } from "react-native";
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
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const pet = useBrowse(async () => fetchPet(id, await identity()), [identity, id]);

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
      <Text style={styles.hint}>
        Corrections, archiving and vaccination entry are done in the console, where the audit trail
        and the reasons that belong with them live.
      </Text>
    </View>
  );
}

export function OwnerRecordScreen({
  id,
  baseUrl,
  role,
  onOpenPet,
}: {
  id: string;
  baseUrl: string;
  role: UserRole;
  onOpenPet: (petId: string) => void;
}) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const owner = useBrowse(async () => fetchOwner(id, await identity()), [identity, id]);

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
                meta={[pet.breed, pet.markings, pet.age].filter(Boolean).join(" · ")}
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

      {record.hasHouseholdLocation ? (
        <Hint>
          This household has a pin on the map. Where it is shown only to staff entitled to exact
          locations — open the Map tab.
        </Hint>
      ) : (
        <Hint>No household pin has been captured for this address.</Hint>
      )}

      {owner.problem ? <Problem problem={owner.problem} /> : null}
      <Text style={styles.hint}>
        Editing a household, archiving it and restoring it are console work, where the audit trail
        that belongs with them lives.
      </Text>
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
