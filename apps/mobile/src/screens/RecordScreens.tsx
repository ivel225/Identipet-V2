import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { ArchiveCard } from "../components/archive-card";
import { EditOwnerForm } from "../components/edit-owner";
import { EditPetForm } from "../components/edit-pet";
import { ReplacementWriter, TagActions } from "../components/tag-actions";
import { PetPhoto } from "../components/pet-photo";
import { OfflineTagLink } from "../components/offline-tag-link";
import { OfflineRecordChange } from "../components/offline-record-change";
import { VaccinationForm } from "../components/vaccination-form";
import { VaccinationDetail } from "../components/vaccination-detail";
import { Text } from "../components/text";
import type { DeviceOwnerDetail, DevicePetDetail, UserRole } from "@identipet/domain";
import {
  Banner,
  Button,
  Card,
  CardTitle,
  EmptyState,
  Field,
  Hint,
  List,
  ListRow,
  MissingInfo,
  PageHeader,
  Badge,
  RegistrationBadge,
  SectionLabel,
  VaccinationBadge,
  useStyles,
} from "../components/ui";
import {
  fetchHouseholdLocation,
  fetchOwner,
  fetchPet,
  linkTagToPet,
  removePetPhoto,
  fetchSimilarOwners,
  type BrowseResult,
  type StockTagIssued,
} from "../api";
import { formatCoordinate, openDirectionsUrl } from "../location-link";
import { useScrollTop } from "../scroll-top";
import {
  forgetRecord,
  ownerDetailFromCache,
  petDetailFromCache,
  petsOfOwner,
  recallRecord,
  rememberRecord,
  savedRecords,
  type RecordKind,
} from "../record-cache";
import { currentGeneration, type StaffScope } from "../scope";
import { capturePhoto, enqueuePhoto } from "../photos";
import { afterPaint, complete, peekHandedOver, recordTiming, takeOver } from "../perf";
import { useBrowse, useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { viewerCan } from "../auth";

/**
 * The two record screens the register's rows open.
 *
 * Both lists have carried a chevron on every row since the redesign, and until
 * now neither went anywhere — an affordance that promises a record and does
 * nothing is worse than a row with no affordance at all, because the second
 * one is at least honest.
 *
 * They were read-only for a while, on the reasoning that amending a record
 * needs the archive, the correction reasons and the audit trail that go with
 * it. What that produced was a field app that could create a record and never
 * fix one: an officer standing at the gate who had just been told the dog is
 * four, not two, had to write it on paper for somebody to retype. So the
 * writes are here now, and they carry those same conditions with them rather
 * than shedding them — an optimistic version on every edit, a reason on every
 * correction, and the same capability checks the console applies, re-decided
 * by the server on each request.
 */

/**
 * A record from the server, or this phone's saved copy when there is no signal.
 *
 * Kept on every successful read, offered only for an OFFLINE failure. A refusal
 * or a missing record evicts the copy instead: the record is gone, or no longer
 * this person's to see, and a saved copy must not outlive that.
 * See `record-cache.ts` for the limits.
 */
async function withSavedCopy<K extends RecordKind>(
  scope: StaffScope | null,
  kind: K,
  id: string,
  load: () => Promise<BrowseResult<K extends "owner" ? DeviceOwnerDetail : DevicePetDetail>>,
): Promise<
  BrowseResult<{
    record: K extends "owner" ? DeviceOwnerDetail : DevicePetDetail;
    savedAt: number | null;
  }>
> {
  type T = K extends "owner" ? DeviceOwnerDetail : DevicePetDetail;
  // The generation the read was made under; the copy is dropped if it moved.
  const generation = currentGeneration();
  const result = await load();

  if (result.kind === "ok") {
    if (scope) void rememberRecord(scope, kind, result.data, { generation });
    return { kind: "ok", data: { record: result.data, savedAt: null } };
  }
  if (!scope) return result;

  if (result.kind === "offline") {
    /*
      The saved copy holds only the allowlisted fields (record-cache.ts), so it
      is rebuilt into the screen's shape with everything else left empty. An
      owner copy brings the animals saved for it, and an animal links back to
      its household — the relationship works offline in both directions.
    */
    if (kind === "owner") {
      const owner = await recallRecord(scope, "owner", id);
      if (owner) {
        const pets = (await savedRecords(scope, "pet")).records;
        return {
          kind: "ok",
          data: {
            record: ownerDetailFromCache(owner, petsOfOwner(owner, pets)) as T,
            savedAt: owner.cachedAt,
          },
        };
      }
    } else {
      const pet = await recallRecord(scope, "pet", id);
      if (pet)
        return {
          kind: "ok",
          data: { record: petDetailFromCache(pet) as T, savedAt: pet.cachedAt },
        };
    }
  } else {
    void forgetRecord(scope, kind, id);
  }

  return result;
}

/** Said above a saved copy, so nobody reads it as live. */
function SavedCopyNotice({ savedAt }: { savedAt: number }) {
  const styles = useStyles();
  const minutes = Math.max(1, Math.round((Date.now() - savedAt) / 60000));
  const age =
    minutes < 60
      ? `${minutes} minute${minutes === 1 ? "" : "s"}`
      : minutes < 60 * 24
        ? `${Math.round(minutes / 60)} hour${Math.round(minutes / 60) === 1 ? "" : "s"}`
        : `${Math.round(minutes / 1440)} day${Math.round(minutes / 1440) === 1 ? "" : "s"}`;
  return (
    <Banner tone="warn" title="Saved copy — no connection">
      <Text style={styles.bodyText}>
        A saved copy refreshed {age} ago, for your account on this server. It holds names, barangay,
        animal details and vaccination standing only — contact details, address, photographs and
        history are not saved on the phone. It may be out of date, and changes need a signal. Pull
        down to try again.
      </Text>
    </Banner>
  );
}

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
  const { scope: petScope, session: petSession } = useSession();
  const pet = useBrowse(
    async () =>
      withSavedCopy(petScope, "pet", id, async () =>
        // A scan handed over for performance testing times this request as its RECORD span.
        fetchPet(id, { ...(await identity()), timing: recordTiming(peekHandedOver(id)) }),
      ),
    [identity, id, petScope],
  );

  // An archived animal's history is read-only, as the server holds it.
  const canVaccinate =
    viewerCan(petSession, role, "manage_vaccinations") && !pet.data?.record.archivedAt;
  const canManageTags = viewerCan(petSession, role, "manage_tags");
  const canEditRecords = viewerCan(petSession, role, "edit_verified_records");
  const canSeeExact = viewerCan(petSession, role, "view_exact_location");
  const petOwnerId = pet.data?.record.ownerId ?? null;
  const petHousehold = useBrowse(async () => {
    if (!petOwnerId) return { kind: "ok" as const, data: null };
    const who = await identity();
    const [ownerRes, locRes] = await Promise.all([
      fetchOwner(petOwnerId, who),
      canSeeExact ? fetchHouseholdLocation(petOwnerId, who) : Promise.resolve(null),
    ]);
    return {
      kind: "ok" as const,
      data: {
        owner: ownerRes.kind === "ok" ? ownerRes.data : null,
        location: locRes && locRes.kind === "ok" ? locRes.data : null,
      },
    };
  }, [identity, petOwnerId, canSeeExact]);

  /*
    Performance testing: the scan that opened this record ends once the record
    (or its failure) has been drawn. A saved copy counts as displayed, and
    says so in the status.
  */
  useEffect(() => {
    if (pet.loading) return;
    const attempt = takeOver(id);
    if (!attempt) return;
    const status = pet.data
      ? pet.data.savedAt === null
        ? "success"
        : "success_saved_copy"
      : pet.problem?.kind === "offline"
        ? "failed_offline"
        : "refused";
    afterPaint(() => complete(attempt, status));
  }, [pet.loading, pet.data, pet.problem, id]);
  const [adding, setAdding] = useState(false);
  const [recorded, setRecorded] = useState<string | null>(null);
  /* Which vaccination is being corrected, if any. */
  const [correcting, setCorrecting] = useState<string | null>(null);
  /** The vaccination whose full record is open ("View"). */
  const [viewing, setViewing] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const scrollTop = useScrollTop();
  /* A replacement collar's code, between being minted and being confirmed. */
  const [replacement, setReplacement] = useState<StockTagIssued | null>(null);

  /*
    A photograph for an animal already in the register.

    Queued, not uploaded here: the phone may be at a gate with no signal, and
    the same queue that carries a capture carries this. It names the pet
    outright, so nothing has to be resolved first.
  */
  const [photoNote, setPhotoNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);

  async function addPhoto(source: "camera" | "library") {
    if (photoBusy) return;
    setPhotoBusy(true);
    setPhotoNote(null);
    try {
      const result = await capturePhoto(source);
      if (result.ok) {
        await enqueuePhoto({ petId: id, fileUri: result.fileUri, byteLength: result.byteLength });
        setPhotoNote({ ok: true, text: "Saved on this phone. It sends when there is signal." });
      } else if (!("cancelled" in result)) {
        setPhotoNote({ ok: false, text: result.reason });
      }
    } catch {
      // Said, not swallowed: a failure here once left the photograph unsaved
      // with nothing on screen to show it.
      setPhotoNote({
        ok: false,
        text: "The photograph could not be saved on this phone. Try again.",
      });
    } finally {
      setPhotoBusy(false);
    }
  }

  /* Linking a tag the office already numbered and wrote. */
  const [linkId, setLinkId] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkNote, setLinkNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function linkTag() {
    if (linking || linkId.trim() === "") return;
    setLinking(true);
    setLinkNote(null);
    try {
      const result = await linkTagToPet(id, linkId.trim(), await identity());
      if (result.kind === "linked") {
        setLinkNote({ ok: true, text: result.message });
        setLinkId("");
        pet.reload();
      } else {
        setLinkNote({ ok: false, text: result.message });
      }
    } finally {
      setLinking(false);
    }
  }

  if (pet.problem && !pet.data) return <Problem problem={pet.problem} />;
  if (!pet.data) return <EmptyState title="Loading the record…" />;

  const record = pet.data.record;
  const savedAt = pet.data.savedAt;
  /*
    A saved copy is read-only. It carries no photograph, tags or vaccination
    rows (record-cache.ts), so every action that decides from those would be
    deciding from fields that were deliberately not saved — offering a "first"
    photograph to an animal that has one, or a tag link to an animal already
    collared. Editing needs the live row version too. All wait for a signal.
  */
  const live = savedAt === null;
  const liveTags = record.tags.filter((tag) => tag.status === "active" || tag.status === "issued");

  return (
    <View style={{ gap: 16 }}>
      {savedAt !== null ? <SavedCopyNotice savedAt={savedAt} /> : null}
      <PageHeader title={record.name}>
        {[record.breed, record.color, record.age].filter(Boolean).join(" · ")}
      </PageHeader>

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <RegistrationBadge status={record.registrationStatus} />
        <VaccinationBadge standing={record.vaccination} />
        <MissingInfo items={record.missing} />
      </View>

      {/*
        A direct fetch returns archived records on purpose — otherwise a row
        could not be opened to be restored — so the record has to say it is
        archived before anything else on the screen is read as current.
      */}
      {record.archivedAt ? (
        <Banner tone="warn" title="This record is archived">
          <Text style={styles.bodyText}>
            It does not appear in searches. It is retained and still referenced by its scan and
            audit history.
          </Text>
        </Banner>
      ) : null}

      {saved ? (
        <Banner tone="ok" title="Saved">
          <Text style={styles.bodyText}>{saved}</Text>
        </Banner>
      ) : null}

      {editing ? (
        <EditPetForm
          record={record}
          identity={identity}
          onCancel={() => setEditing(false)}
          onSaved={(message) => {
            setEditing(false);
            setSaved(message);
            pet.reload();
            scrollTop();
          }}
        />
      ) : (
        <Card>
          <CardTitle>Animal</CardTitle>
          <Detail label="Species" value={record.species} />
          <Detail label="Sex" value={record.sex} />
          <Detail label="Breed" value={record.breed} />
          <Detail label="Colour" value={record.color} />
          <Detail label="Markings" value={record.markings} />
          <Detail label="Age" value={record.age} />
          {/*
            Offered to everybody signed in, and refused by the server for a
            VERIFIED record without `edit_verified_records`. The capability is
            about amending what the office has already checked, not about
            editing at all: field personnel correct their own drafts.
          */}
          {live && canEditRecords ? (
            <Button
              label="Edit this record"
              variant="secondary"
              onPress={() => {
                setSaved(null);
                setEditing(true);
              }}
            />
          ) : null}
        </Card>
      )}

      <Card>
        <CardTitle>Photograph</CardTitle>
        {record.photoId ? (
          <PetPhoto
            baseUrl={baseUrl}
            photoId={record.photoId}
            petName={record.name}
            identity={identity}
          />
        ) : (
          <Hint>
            {live
              ? "No photograph on file. A picture is what identifies this animal once a collar is gone."
              : "Photographs are not kept in the saved copy. They show here once there is a signal."}
          </Hint>
        )}
        {live && canEditRecords ? (
          <>
            <Hint>Location and other camera data are removed on this phone before it is sent.</Hint>
            <Button
              label={record.photoId ? "Replace photograph" : "Take a photograph"}
              icon="pets"
              onPress={() => void addPhoto("camera")}
              busy={photoBusy}
            />
            <Button
              label="Choose from gallery"
              variant="secondary"
              onPress={() => void addPhoto("library")}
              disabled={photoBusy}
            />
          </>
        ) : null}
        {live && record.photoId && canEditRecords ? (
          <Button
            label="Remove photograph"
            variant="secondary"
            disabled={photoBusy}
            onPress={() => {
              void (async () => {
                setPhotoBusy(true);
                try {
                  const result = await removePetPhoto(record.id, await identity());
                  setPhotoNote({ ok: result.kind === "done", text: result.message });
                  if (result.kind === "done") pet.reload();
                } finally {
                  setPhotoBusy(false);
                }
              })();
            }}
          />
        ) : null}
        {photoNote ? (
          <Banner tone={photoNote.ok ? "ok" : "warn"} title={photoNote.ok ? "Saved" : "Not saved"}>
            <Text style={styles.bodyText}>{photoNote.text}</Text>
          </Banner>
        ) : null}
      </Card>

      <View style={{ gap: 8 }}>
        <SectionLabel>Household</SectionLabel>
        <List>
          <ListRow
            first
            icon="owners"
            title={record.ownerName}
            meta={
              [
                petHousehold.data?.owner?.contactNumber,
                petHousehold.data?.owner?.address,
                petHousehold.data?.owner?.barangayName,
              ]
                .filter(Boolean)
                .join(" · ") || "Open the household record"
            }
            onPress={() => onOpenOwner(record.ownerId)}
          />
        </List>
        {petHousehold.data?.location ? (
          <Card>
            <CardTitle>Household location</CardTitle>
            {petHousehold.data.owner?.address ? (
              <Detail label="Address" value={petHousehold.data.owner.address} />
            ) : null}
            <Detail
              label="Coordinates"
              value={`${formatCoordinate(petHousehold.data.location.latitude)}, ${formatCoordinate(petHousehold.data.location.longitude)}`}
            />
            <View style={{ marginTop: 10 }}>
              <Button
                label="Directions"
                icon="map"
                variant="secondary"
                onPress={() =>
                  void Linking.openURL(
                    openDirectionsUrl(
                      petHousehold.data!.location!.latitude,
                      petHousehold.data!.location!.longitude,
                    ),
                  )
                }
              />
            </View>
          </Card>
        ) : null}
      </View>

      <View style={{ gap: 8 }}>
        <SectionLabel>Vaccinations</SectionLabel>

        {recorded ? (
          <Banner tone="ok" title="Vaccination recorded">
            <Text style={{ fontSize: 13 }}>{recorded}</Text>
          </Banner>
        ) : null}

        {/* The console's "Add vaccination", for staff who manage them. */}
        {live && canVaccinate && !adding ? (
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
            <Hint>
              {live
                ? "No vaccinations recorded for this animal."
                : "Vaccination records are not kept in the saved copy; the standing above is from when it was saved."}
            </Hint>
          </Card>
        ) : (
          <List>
            {record.vaccinations.map((shot, index) => (
              <ListRow
                key={shot.id}
                first={index === 0}
                title={shot.vaccineName}
                meta={[
                  /*
                    A corrected row says so. The history keeps both on purpose
                    — a clinical record whose corrections were removed cannot
                    be audited — and a row that did not say which it was would
                    show a superseded shot as if it still stood.
                  */
                  shot.archivedAt ? "Corrected — superseded" : `Given ${shot.dateAdministered}`,
                  shot.nextDueDate ? `next due ${shot.nextDueDate}` : null,
                  shot.facility,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                /*
                  "View", not "Correct": opening a record to read it is the
                  common case, and correcting is a step inside it for those who
                  may. Dated in the label because a yearly rabies shot gives one
                  row per year.
                */
                badges={
                  <Badge tone="neutral" mark="ring">
                    View
                  </Badge>
                }
                onPress={() => {
                  setRecorded(null);
                  setAdding(false);
                  setCorrecting(null);
                  setViewing((current) => (current === shot.id ? null : shot.id));
                }}
              />
            ))}
          </List>
        )}

        {record.vaccinations
          .filter((shot) => shot.id === viewing || shot.id === correcting)
          .map((shot) =>
            correcting === shot.id && live && canVaccinate && shot.archivedAt === null ? (
              <VaccinationForm
                key={shot.id}
                petId={record.id}
                species={record.species}
                identity={identity}
                correcting={shot}
                onCancel={() => setCorrecting(null)}
                onRecorded={(message) => {
                  setCorrecting(null);
                  setViewing(null);
                  setRecorded(message);
                  pet.reload();
                }}
              />
            ) : (
              <VaccinationDetail
                key={shot.id}
                shot={shot}
                canCorrect={live && canVaccinate}
                onCorrect={() => setCorrecting(shot.id)}
                onClose={() => setViewing(null)}
              />
            ),
          )}
      </View>

      <View style={{ gap: 8 }}>
        <SectionLabel>Collar tags</SectionLabel>
        {record.tags.length === 0 ? (
          <Card>
            <Hint>
              {live
                ? "No collar tag has been issued for this animal."
                : "Collar tags are not kept in the saved copy. They show here once there is a signal."}
            </Hint>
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

        {/*
          The console's "link a tag" on a pet record. The ID is the number
          printed on the plastic; the server refuses one that was never scanned
          back, one already linked, and an animal that holds a live tag.

          Offered only to an animal WITHOUT a live tag. It used to sit under a
          collar that was plainly active, inviting a link the server could only
          refuse — the replace actions below are the way to change that collar.
        */}
        {/*
          With no signal the tags are not in the saved copy, so whether this
          animal has one is the server's to say: the link is queued and the
          server refuses it if the animal was tagged meanwhile.
        */}
        {!live && canManageTags ? (
          <OfflineTagLink baseUrl={baseUrl} role={role} petId={record.id} petName={record.name} />
        ) : null}
        {live && canManageTags && liveTags.length === 0 ? (
          <Card>
            <Field
              label="Link a tag by ID"
              value={linkId}
              onChangeText={setLinkId}
              placeholder="e.g. CDO-000001"
              autoCapitalize="none"
              hint="A tag already written and confirmed."
            />
            <Button
              label="Link tag"
              icon="tags"
              variant="secondary"
              onPress={() => void linkTag()}
              busy={linking}
              disabled={linkId.trim() === ""}
            />
          </Card>
        ) : null}
        {/* Outside the card: a successful link hides it, and the news must stay. */}
        {linkNote ? (
          <Banner tone={linkNote.ok ? "ok" : "warn"} title={linkNote.ok ? "Linked" : "Not linked"}>
            <Text style={styles.bodyText}>{linkNote.text}</Text>
          </Banner>
        ) : null}

        {replacement ? (
          <ReplacementWriter
            key={replacement.tagId}
            issued={replacement}
            identity={identity}
            onConfirmed={(message) => {
              setReplacement(null);
              setSaved(message);
              pet.reload();
              scrollTop();
            }}
          />
        ) : null}

        {/*
          Replace, deactivate — the console's tag maintenance, offered only on
          a collar that is still live. A tag already replaced or revoked is
          this animal's history, and the server refuses to act on one anyway.
        */}
        {live && canManageTags
          ? liveTags
              // The one being written has the writer above; a second card for
              // it would offer to replace a collar that does not exist yet.
              .filter((tag) => tag.id !== replacement?.tagId)
              .map((tag) => (
                <TagActions
                  key={tag.id}
                  tag={tag}
                  identity={identity}
                  onChanged={() => pet.reload()}
                  onReplacementIssued={setReplacement}
                />
              ))
          : null}
      </View>

      {/*
        Archiving last, as it is on the console's page: it is the heaviest
        thing on the screen and belongs after everything somebody came here to
        read.
      */}
      {!live && canEditRecords ? <OfflineRecordChange kind="pet" record={record} /> : null}
      {live && canEditRecords ? (
        <ArchiveCard
          kind="pet"
          id={record.id}
          name={record.name}
          archivedAt={record.archivedAt}
          archiveReason={record.archiveReason}
          identity={identity}
          onChanged={() => pet.reload()}
        />
      ) : null}

      {pet.problem ? <Problem problem={pet.problem} /> : null}
    </View>
  );
}

export function OwnerRecordScreen({
  id,
  baseUrl,
  role,
  onOpenPet,
  onOpenOwner,
  onShowOnMap,
  onRecordLocation,
  onAddPet,
}: {
  id: string;
  baseUrl: string;
  role: UserRole;
  onOpenPet: (petId: string) => void;
  /** Opens another household — a possible duplicate of this one. */
  onOpenOwner: (ownerId: string) => void;
  /** Opens the Map tab centred on this household. */
  onShowOnMap?: (ownerId: string) => void;
  /** Opens the location capture for this household. */
  onRecordLocation?: (ownerId: string, householdName: string) => void;
  /** Registers an animal to this household — the console's "Add pet". */
  onAddPet?: (ownerId: string, householdName: string) => void;
}) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const { scope: ownerScope, session } = useSession();
  const canSeeExact = viewerCan(session, role, "view_exact_location");
  const canViewAggregateMap = viewerCan(session, role, "view_aggregate_map");
  const canEditRecords = viewerCan(session, role, "edit_verified_records");
  const canRegister = viewerCan(session, role, "register_records");
  const owner = useBrowse(
    async () =>
      withSavedCopy(ownerScope, "owner", id, async () => fetchOwner(id, await identity())),
    [identity, id, ownerScope],
  );
  /*
    The console's "Possible duplicate record" on a household's page: the same
    similarity lookup, excluding this household itself.
  */
  const first = owner.data?.record.firstName ?? "";
  const last = owner.data?.record.lastName ?? "";
  const similar = useBrowse(
    async () =>
      canRegister && first && last
        ? fetchSimilarOwners(first, last, await identity(), id)
        : { kind: "ok" as const, data: { rows: [] } },
    [identity, id, first, last, canRegister],
  );
  const canFetchLocation = Boolean(
    canSeeExact &&
    owner.data &&
    owner.data.savedAt === null &&
    owner.data.record.hasHouseholdLocation,
  );
  const exactLocation = useBrowse<{ longitude: number; latitude: number } | null>(
    async () =>
      canFetchLocation
        ? fetchHouseholdLocation(id, await identity())
        : { kind: "ok" as const, data: null },
    [identity, id, canFetchLocation],
  );
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const scrollTop = useScrollTop();

  if (owner.problem && !owner.data) return <Problem problem={owner.problem} />;
  if (!owner.data) return <EmptyState title="Loading the record…" />;

  const record = owner.data.record;
  const savedAt = owner.data.savedAt;
  /** A saved copy is read-only, except for adding an animal, which queues. */
  const live = savedAt === null;

  return (
    <View style={{ gap: 16 }}>
      {savedAt !== null ? <SavedCopyNotice savedAt={savedAt} /> : null}
      <PageHeader title={record.name}>{record.address ?? "No address recorded"}</PageHeader>

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <RegistrationBadge status={record.registrationStatus} />
        <MissingInfo items={record.missing} />
      </View>

      {record.archivedAt ? (
        <Banner tone="warn" title="This record is archived">
          <Text style={styles.bodyText}>
            It does not appear in searches. It is retained and still referenced by its history.
          </Text>
        </Banner>
      ) : null}

      {(similar.data?.rows.length ?? 0) > 0 ? (
        <Banner tone="warn" title="Possible duplicate record">
          <Text style={styles.bodyText}>
            {similar.data!.rows.length} other{" "}
            {similar.data!.rows.length === 1
              ? "household looks similar"
              : "households look similar"}
            . Confirm these are different households before adding new records.
          </Text>
          {similar.data!.rows.map((match) => (
            <Button
              key={match.id}
              label={`Open ${match.name}${match.exact ? " (identical name)" : ""}`}
              variant="secondary"
              onPress={() => onOpenOwner(match.id)}
            />
          ))}
        </Banner>
      ) : null}

      {saved ? (
        <Banner tone="ok" title="Saved">
          <Text style={styles.bodyText}>{saved}</Text>
        </Banner>
      ) : null}

      {editing ? (
        <EditOwnerForm
          record={record}
          identity={identity}
          onCancel={() => setEditing(false)}
          onSaved={(message) => {
            setEditing(false);
            setSaved(message);
            owner.reload();
            scrollTop();
          }}
        />
      ) : (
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

          {live && canEditRecords ? (
            <Button
              label="Edit this household"
              variant="secondary"
              onPress={() => {
                setSaved(null);
                setEditing(true);
              }}
            />
          ) : null}
        </Card>
      )}

      {/*
        The console's "Add pet" on a household record: the animal is registered
        straight to this household, with no second search for it.
      */}
      {canRegister && onAddPet ? (
        <Button label="Add pet" icon="pets" onPress={() => onAddPet(record.id, record.name)} />
      ) : null}

      <View style={{ gap: 8 }}>
        <SectionLabel>Animals</SectionLabel>
        {record.pets.length === 0 ? (
          <Card>
            <Hint>
              {live
                ? "No animals are registered to this household."
                : "No animals of this household are saved on this phone."}
            </Hint>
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
                    <MissingInfo items={pet.missing} />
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
          {!live ? (
            <Hint>
              Whether a location is recorded is not kept in the saved copy. It shows here once there
              is a signal.
            </Hint>
          ) : record.hasHouseholdLocation ? (
            <>
              <Hint>A location has been recorded for this household.</Hint>
              <Detail label="Address" value={record.address} />
              {canSeeExact ? (
                <>
                  {exactLocation.loading ? (
                    <Hint>Loading exact coordinates…</Hint>
                  ) : exactLocation.data ? (
                    <>
                      <Detail
                        label="Coordinates"
                        value={`${formatCoordinate(exactLocation.data.latitude)}, ${formatCoordinate(exactLocation.data.longitude)}`}
                      />
                      <View style={{ marginTop: 10 }}>
                        <Button
                          label="Directions"
                          icon="map"
                          onPress={() =>
                            void Linking.openURL(
                              openDirectionsUrl(
                                exactLocation.data!.latitude,
                                exactLocation.data!.longitude,
                              ),
                            )
                          }
                        />
                      </View>
                    </>
                  ) : exactLocation.problem ? (
                    <Hint>{exactLocation.problem.message}</Hint>
                  ) : null}
                  {canViewAggregateMap && onShowOnMap ? (
                    <View style={{ marginTop: 8 }}>
                      <Button
                        label="Show on the map"
                        icon="map"
                        variant="secondary"
                        onPress={() => onShowOnMap(record.id)}
                      />
                    </View>
                  ) : null}
                </>
              ) : (
                <Hint>Exact locations are shown only to staff entitled to them.</Hint>
              )}
            </>
          ) : (
            <>
              <Hint>
                {canEditRecords
                  ? "No household location has been captured yet. Record it at the gate, with the household's agreement — it is saved on this phone and sent when there is a signal."
                  : "No household location has been recorded yet."}
              </Hint>
              {/* A saved copy does not know whether a location exists: online only. */}
              {live && canEditRecords && onRecordLocation ? (
                <Button
                  label="Record location"
                  icon="map"
                  onPress={() => onRecordLocation(record.id, record.name)}
                />
              ) : null}
            </>
          )}
        </Card>
      </View>

      {!live && canEditRecords ? <OfflineRecordChange kind="owner" record={record} /> : null}
      {live && canEditRecords ? (
        <ArchiveCard
          kind="owner"
          id={record.id}
          name={record.name}
          archivedAt={record.archivedAt}
          archiveReason={record.archiveReason}
          identity={identity}
          onChanged={() => owner.reload()}
        />
      ) : null}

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
