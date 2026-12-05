import { useEffect, useState } from "react";
import { Alert, Image, Linking, View } from "react-native";
import { ArchiveCard } from "../components/archive-card";
import { EditOwnerForm } from "../components/edit-owner";
import { EditPetForm } from "../components/edit-pet";
import { ReplacementWriter, TagActions } from "../components/tag-actions";
import { TagAssign, type TagReplacement } from "../components/tag-assign";
import {
  describeRemovalWarning,
  describeEditResult,
  draftOpenId,
  findOwnerDraft,
  findPetDraft,
  petDrafts,
  petsOfOwnerDraft,
  removalCountsFor,
  unshown,
  useOutboxSnapshot,
} from "../local-records";
import { PetPhoto } from "../components/pet-photo";
import { OfflineTagLink } from "../components/offline-tag-link";
import { OfflineRecordChange } from "../components/offline-record-change";
import { DraftOwnerEditForm, DraftPetEditForm } from "../components/correct-capture";
import { VaccinationForm } from "../components/vaccination-form";
import { VaccinationDetail } from "../components/vaccination-detail";
import { Text } from "../components/text";
import {
  CDO_BARANGAYS,
  type DeviceOwnerDetail,
  type DevicePetDetail,
  type UserRole,
} from "@identipet/domain";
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
import { Paged } from "../components/page-footer";
import {
  fetchHouseholdLocation,
  fetchOwner,
  fetchPet,
  linkTagToPet,
  removePetPhoto,
  fetchSimilarOwners,
  type BrowseResult,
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
  type CachedOwner,
  type RecordKind,
} from "../record-cache";
import { currentGeneration, type StaffScope } from "../scope";
import {
  capturePhoto,
  discardPhotosFor,
  enqueuePhoto,
  pendingPhotos,
  type QueuedPhoto,
} from "../photos";
import { afterPaint, complete, peekHandedOver, recordTiming, takeOver } from "../perf";
import { useBrowse, useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { viewerCan } from "../auth";
import { useBarangayList } from "../barangay-list";
import { discard, type EditCaptureResult } from "../outbox";
import { displaySex } from "../pet-sex";
import { reasonText } from "../field-access-copy";
import {
  applyPendingChangesToOwnerDetail,
  applyPendingChangesToPetDetail,
} from "../use-saved-records";
import { discardTagLinksFor, tagLinks, type QueuedTagLink } from "../tag-links";
import { currentLabel, offlineTags, type OfflineTag } from "../offline-tags";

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

/**
 * One tag per animal, on a page with no live view of its tags: a pet still
 * waiting to sync, or a pet in the register opened from its saved copy.
 *
 * A link still waiting means a second tag could only be refused when it syncs
 * (and a chip written for it would be left with nowhere to go), so neither way
 * to add one is offered. A refused (failed) link does not count: another tag
 * may then be chosen. A write under way keeps its writer open even though its
 * own link now waits — the link is queued before the chip is written — until
 * the writer says the write is over. `enqueueTagLink` refuses a second link
 * too, as the backstop.
 */
export function oneTagRule(
  links: readonly Pick<QueuedTagLink, "status">[],
  writing: boolean,
): { showWaitingHint: boolean; canWrite: boolean; canLink: boolean } {
  const tagWaiting = links.some((link) => link.status === "pending");
  return {
    showWaitingHint: tagWaiting && !writing,
    canWrite: !tagWaiting || writing,
    canLink: !tagWaiting && !writing,
  };
}

function TagWaitingHint() {
  return (
    <Hint>
      This animal already has a tag waiting to link. To use a different tag, discard this one in the
      Queue first.
    </Hint>
  );
}

/** What the writer said before it closed: the chip is written and its link saved. */
function TagVerifiedNotice({ name }: { name: string }) {
  const styles = useStyles();
  return (
    <Banner tone="ok" title="Tag verified">
      <Text style={styles.bodyText}>
        Saved on this phone. This tag will link to {name} when the phone syncs.
      </Text>
    </Banner>
  );
}

export function PetRecordScreen({
  id: requestedId,
  baseUrl,
  role,
  onOpenOwner,
  onSyncNow,
  onRemoved,
}: {
  id: string;
  baseUrl: string;
  role: UserRole;
  onOpenOwner: (ownerId: string) => void;
  onSyncNow?: () => void;
  onRemoved?: (summary: string) => void;
}) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const { scope: petScope, session: petSession } = useSession();
  const outbox = useOutboxSnapshot();
  const outboxItems = outbox?.items ?? [];
  const draft = findPetDraft(outboxItems, requestedId);
  const id = draft?.entityId ?? requestedId;
  const canWriteTag =
    viewerCan(petSession, role, "manage_tags") && viewerCan(petSession, role, "register_records");
  const pet = useBrowse(
    async () =>
      draft && !draft.entityId
        ? { kind: "offline" as const, message: "Waiting to sync." }
        : withSavedCopy(petScope, "pet", id, async () =>
            // A scan handed over for performance testing times this request as its RECORD span.
            fetchPet(id, { ...(await identity()), timing: recordTiming(peekHandedOver(id)) }),
          ),
    [identity, id, petScope, draft?.entityId],
  );

  // An archived animal's history is read-only, as the server holds it.
  const canVaccinate =
    viewerCan(petSession, role, "manage_vaccinations") && !pet.data?.record.archivedAt;
  const canManageTags = viewerCan(petSession, role, "manage_tags");
  const canEditRecords = viewerCan(petSession, role, "edit_verified_records");
  const canSeeExact = viewerCan(petSession, role, "view_exact_location");
  const petOwnerId = pet.data?.record.ownerId ?? draft?.ownerId ?? null;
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
  const [editingDraft, setEditingDraft] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const scrollTop = useScrollTop();
  const [replacement, setReplacement] = useState<TagReplacement | null>(null);
  const [tagWriterVisible, setTagWriterVisible] = useState(false);
  const [tagWriterVersion, setTagWriterVersion] = useState(0);
  const [draftMediaRev, setDraftMediaRev] = useState(0);
  const [draftPhotos, setDraftPhotos] = useState<QueuedPhoto[]>([]);
  const [draftLinks, setDraftLinks] = useState<QueuedTagLink[]>([]);
  const [draftTags, setDraftTags] = useState<OfflineTag[]>([]);
  /*
    The animal whose tag writer has a write under way (the waiting capture's
    local id, or the register id). A write queues its link BEFORE the chip is
    written, so the writer must stay mounted until the write ends even though a
    link now waits. Cleared when the writer reports the write over — finished,
    cancelled or failed — so the one-tag rule applies again. See `oneTagRule`.
  */
  const [writerFor, setWriterFor] = useState<string | null>(null);
  /* "Tag verified" for a write that ended: the writer closes once its link waits. */
  const [tagVerifiedFor, setTagVerifiedFor] = useState<string | null>(null);
  /* Links queued for an animal in the register, shown while its saved copy is open. */
  const [recordLinks, setRecordLinks] = useState<QueuedTagLink[]>([]);
  const [cachedOwner, setCachedOwner] = useState<CachedOwner | null>(null);

  /** Props for a tag writer on this page, keyed to the animal it writes for. */
  function writerEvents(animal: string) {
    return {
      onBusyChange: (writing: boolean) => {
        if (writing) {
          setWriterFor(animal);
          setTagVerifiedFor(null);
          return;
        }
        setWriterFor((current) => (current === animal ? null : current));
        // Re-read the queue: the write may have queued its link, or released it.
        setDraftMediaRev((v) => v + 1);
      },
      onOfflineConfirmed: () => {
        setTagVerifiedFor(animal);
        setDraftMediaRev((v) => v + 1);
      },
    };
  }

  const stillWaiting = Boolean(draft) && !draft?.entityId;
  useEffect(() => {
    let live = true;
    if (stillWaiting) {
      setRecordLinks([]);
      return;
    }
    void tagLinks()
      .catch(() => [])
      .then((links) => {
        if (live) setRecordLinks(links.filter((l) => l.petId === id));
      });
    return () => {
      live = false;
    };
  }, [id, stillWaiting, outbox, draftMediaRev]);

  useEffect(() => {
    let live = true;
    if (!draft) {
      setDraftPhotos([]);
      setDraftLinks([]);
      setDraftTags([]);
      setCachedOwner(null);
      return;
    }
    void Promise.all([
      pendingPhotos().catch(() => []),
      tagLinks().catch(() => []),
      offlineTags().catch(() => []),
      petScope && draft.ownerId
        ? recallRecord(petScope, "owner", draft.ownerId).catch(() => null)
        : Promise.resolve(null),
    ]).then(([photos, links, tags, ownerCopy]) => {
      if (!live) return;
      setDraftPhotos(photos.filter((p) => p.petClientOperationId === draft.localId));
      setDraftLinks(links.filter((l) => l.petClientOperationId === draft.localId));
      setDraftTags(tags);
      setCachedOwner(ownerCopy);
    });
    return () => {
      live = false;
    };
  }, [draft?.localId, draft?.ownerId, outbox, petScope, draftMediaRev]);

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

  function confirmRemovePetDraft() {
    if (!draft) return;
    void (async () => {
      const [photos, links] = await Promise.all([
        pendingPhotos().catch(() => []),
        tagLinks().catch(() => []),
      ]);
      const counts = removalCountsFor(draft.localId, outboxItems, photos, links);
      Alert.alert(`Remove ${draft.name}?`, describeRemovalWarning(counts), [
        { text: "Keep", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => {
            void (async () => {
              const res = await discard(draft.localId);
              if (res.kind === "discarded") {
                await discardPhotosFor(res.petOperationIds);
                await discardTagLinksFor(res.petOperationIds);
                onRemoved?.(`${draft.name} removed from this phone.`);
              } else {
                setSaved(
                  "This capture is being sent or has already synced. Refresh and try again.",
                );
              }
            })();
          },
        },
      ]);
    })();
  }

  const hasServerPet = Boolean(pet.data) && (!draft || Boolean(draft.entityId));
  if (draft && (!draft.entityId || (!hasServerPet && pet.problem?.kind !== "refused"))) {
    const ownerDraft = draft.ownerLocalId
      ? findOwnerDraft(outboxItems, draft.ownerLocalId)
      : undefined;
    const ownerTitle =
      ownerDraft?.name ??
      petHousehold.data?.owner?.name ??
      cachedOwner?.displayName ??
      draft.ownerName ??
      "Household";
    const ownerMeta = ownerDraft
      ? [
          ownerDraft.contactNumber,
          ownerDraft.addressLine,
          ownerDraft.barangayName,
          "Saved on this phone",
        ]
          .filter(Boolean)
          .join(" · ")
      : [
          petHousehold.data?.owner?.contactNumber,
          petHousehold.data?.owner?.address,
          petHousehold.data?.owner?.barangayName ?? cachedOwner?.barangayName,
        ]
          .filter(Boolean)
          .join(" · ") || "Open the household record";
    const ownerOpenTarget = ownerDraft ? draftOpenId(ownerDraft) : draft.ownerId;
    const tagById = new Map(draftTags.map((t) => [t.id, t]));
    const tagRule = oneTagRule(draftLinks, writerFor === draft.localId);
    const draftWriter = writerEvents(draft.localId);
    const firstPhoto = draftPhotos[0] ?? null;

    return (
      <View style={{ gap: 16 }}>
        {draft.state === "failed" && draft.needsAttention ? (
          <Banner tone="bad" title="Sync refused — kept on this phone">
            <Text style={styles.bodyText}>
              {draft.lastError ??
                reasonText(draft.reason ?? undefined) ??
                "The server refused this capture."}
            </Text>
          </Banner>
        ) : draft.state === "synced" ? (
          <Banner tone="ok" title="Synced — loading latest server record">
            <Text style={styles.bodyText}>
              This animal is now in the register. Loading the latest details from the office.
            </Text>
          </Banner>
        ) : (
          <Banner
            tone={draft.state === "syncing" ? "info" : "warn"}
            title={
              draft.state === "syncing"
                ? "Syncing to the office…"
                : "Saved on this phone, waiting to sync"
            }
          >
            <Text style={styles.bodyText}>
              {draft.state === "syncing"
                ? "This capture is being sent now. Editing waits for the send to finish."
                : "Everything entered is kept safely on this phone and will send automatically when there is signal."}
            </Text>
          </Banner>
        )}

        <PageHeader title={draft.name}>
          {[draft.breed, draft.color, draft.age].filter(Boolean).join(" · ")}
        </PageHeader>

        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Badge tone="warning" mark="ring">
            {draft.editedAt ? "Edited, waiting to sync" : "Waiting to sync"}
          </Badge>
        </View>

        {saved ? (
          <Banner tone="ok" title="Saved">
            <Text style={styles.bodyText}>{saved}</Text>
          </Banner>
        ) : null}

        {editingDraft ? (
          <DraftPetEditForm
            draft={draft}
            currentPhoto={firstPhoto}
            scope={petScope ?? undefined}
            role={role}
            capabilities={petSession?.capabilities ?? null}
            onCancel={() => setEditingDraft(false)}
            onSaved={(res: EditCaptureResult) => {
              setEditingDraft(false);
              setDraftMediaRev((v) => v + 1);
              setSaved(describeEditResult(res));
              onSyncNow?.();
              scrollTop();
            }}
          />
        ) : (
          <Card>
            <CardTitle>Animal</CardTitle>
            <Detail label="Species" value={draft.species} />
            <Detail label="Sex" value={displaySex(draft.sex)} />
            <Detail label="Breed" value={draft.breed} />
            <Detail label="Colour" value={draft.color} />
            <Detail label="Birth date" value={draft.birthDate} />
            <Detail label="Age" value={draft.age} />
            <Detail label="Markings" value={draft.distinguishingMarks} />
            {draft.editHistory.length > 0 ? (
              <Hint>
                {`${draft.editHistory.length} offline edit${draft.editHistory.length === 1 ? "" : "s"} saved · last edited ${new Date(draft.editHistory[draft.editHistory.length - 1]!.savedAt).toLocaleString()}`}
              </Hint>
            ) : null}
            {canEditRecords && draft.reason !== "forbidden" && draft.state !== "synced" ? (
              <Button
                label="Edit"
                variant="secondary"
                onPress={() => {
                  setSaved(null);
                  setEditingDraft(true);
                }}
              />
            ) : null}
          </Card>
        )}

        <Card>
          <CardTitle>Photograph</CardTitle>
          {firstPhoto ? (
            <>
              <View style={{ borderRadius: 12, overflow: "hidden", marginTop: 8 }}>
                <Image
                  accessibilityLabel={`${draft.name}, photograph saved on this phone`}
                  source={{ uri: firstPhoto.fileUri }}
                  style={{ width: "100%", aspectRatio: 4 / 3 }}
                  resizeMode="cover"
                />
              </View>
              <Hint>Photograph saved on this phone — uploads once this animal syncs.</Hint>
            </>
          ) : (
            <Hint>No photograph queued for this animal yet.</Hint>
          )}
        </Card>

        {ownerOpenTarget ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>Household</SectionLabel>
            <List>
              <ListRow
                first
                icon="owners"
                title={ownerTitle}
                meta={ownerMeta}
                onPress={() => onOpenOwner(ownerOpenTarget)}
              />
            </List>
            {ownerDraft?.location && canSeeExact ? (
              <Card>
                <CardTitle>Household location</CardTitle>
                {ownerDraft.addressLine ? (
                  <Detail label="Address" value={ownerDraft.addressLine} />
                ) : null}
                <Detail
                  label="Coordinates"
                  value={`${formatCoordinate(ownerDraft.location.latitude)}, ${formatCoordinate(ownerDraft.location.longitude)}`}
                />
                <View style={{ marginTop: 10 }}>
                  <Button
                    label="Directions"
                    icon="map"
                    variant="secondary"
                    onPress={() =>
                      void Linking.openURL(
                        openDirectionsUrl(
                          ownerDraft.location!.latitude,
                          ownerDraft.location!.longitude,
                        ),
                      )
                    }
                  />
                </View>
              </Card>
            ) : null}
          </View>
        ) : null}

        <View style={{ gap: 8 }}>
          <SectionLabel>Vaccinations</SectionLabel>
          <Card>
            <Hint>
              No vaccinations recorded yet. Vaccinations can be added once this animal reaches the
              register.
            </Hint>
          </Card>
        </View>

        <View style={{ gap: 8 }}>
          <SectionLabel>Collar tags</SectionLabel>
          {draftLinks.length > 0 ? (
            <List>
              {draftLinks.map((link, index) => {
                const offlineTag = link.offlineTagId ? tagById.get(link.offlineTagId) : undefined;
                const displayLabel = offlineTag ? currentLabel(offlineTag) : link.label;
                return (
                  <ListRow
                    key={link.id}
                    first={index === 0}
                    icon="tags"
                    title={displayLabel}
                    meta={
                      link.lastError ??
                      (offlineTag
                        ? "Numbered offline — links once tag and pet sync"
                        : "Saved on this phone — links after sync")
                    }
                  />
                );
              })}
            </List>
          ) : (
            <Card>
              <Hint>No collar tag queued for this animal yet.</Hint>
            </Card>
          )}
          {tagVerifiedFor === draft.localId && tagRule.showWaitingHint ? (
            <TagVerifiedNotice name={draft.name} />
          ) : null}
          {tagRule.showWaitingHint ? <TagWaitingHint /> : null}
          {canWriteTag && tagRule.canWrite ? (
            <TagAssign
              baseUrl={baseUrl}
              role={role}
              target={{ petClientOperationId: draft.localId, name: draft.name }}
              writeLabel="Write new NFC tag"
              onBusyChange={draftWriter.onBusyChange}
              onOfflineConfirmed={() => {
                pet.reload();
                draftWriter.onOfflineConfirmed();
              }}
            />
          ) : null}
          {/*
            A tag already written and confirmed (in Tag storage, or numbered on
            this phone) can be linked without a blank one, queued behind this
            capture as a tag picked on the registration form is. One tag per
            animal: hidden while a link waits or a write is under way, and while
            the capture is being sent.
          */}
          {canManageTags && tagRule.canLink && draft.state !== "syncing" ? (
            <OfflineTagLink
              baseUrl={baseUrl}
              role={role}
              target={{ petClientOperationId: draft.localId }}
              petName={draft.name}
              onQueued={() => setDraftMediaRev((v) => v + 1)}
            />
          ) : null}
        </View>

        {canEditRecords && draft.state !== "synced" && draft.state !== "syncing" ? (
          <Button
            label="Remove waiting capture"
            variant="secondary"
            onPress={confirmRemovePetDraft}
          />
        ) : null}
      </View>
    );
  }

  if (pet.problem && !pet.data) return <Problem problem={pet.problem} />;
  if (!pet.data) return <EmptyState title="Loading the record…" />;

  const rawRecord = pet.data.record;
  const savedAt = pet.data.savedAt;
  /*
    A saved copy is read-only. It carries no photograph, tags or vaccination
    rows (record-cache.ts), so every action that decides from those would be
    deciding from fields that were deliberately not saved — offering a "first"
    photograph to an animal that has one, or a tag link to an animal already
    collared. Editing needs the live row version too. All wait for a signal.
  */
  const live = savedAt === null;
  const record = live ? rawRecord : applyPendingChangesToPetDetail(rawRecord, outboxItems);
  const liveTags = record.tags.filter((tag) => tag.status === "active" || tag.status === "issued");
  const offlineTagRule = oneTagRule(recordLinks, writerFor === record.id);
  const recordWriter = writerEvents(record.id);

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
          <Detail label="Sex" value={displaySex(record.sex)} />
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
          <Paged rows={record.vaccinations} list={`pet:${record.id}:vaccinations`}>
            {(shots) => (
              <List>
                {shots.map((shot, index) => (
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
          </Paged>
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
          <Paged rows={record.tags} list={`pet:${record.id}:tags`}>
            {(tags) => (
              <List>
                {tags.map((tag, index) => (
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
          </Paged>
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
        {/*
          Offline, the same one-tag rule as a waiting capture: once a link is
          queued for this animal, neither way to add another is offered.
        */}
        {!live && recordLinks.length > 0 ? (
          <List>
            {recordLinks.map((link, index) => (
              <ListRow
                key={link.id}
                first={index === 0}
                icon="tags"
                title={link.label}
                meta={link.lastError ?? "Saved on this phone — links when back online"}
              />
            ))}
          </List>
        ) : null}
        {!live && tagVerifiedFor === record.id && offlineTagRule.showWaitingHint ? (
          <TagVerifiedNotice name={record.name} />
        ) : null}
        {!live && offlineTagRule.showWaitingHint ? <TagWaitingHint /> : null}
        {canWriteTag &&
        !record.archivedAt &&
        !replacement &&
        (live ? liveTags.length === 0 || tagWriterVisible : offlineTagRule.canWrite) ? (
          <TagAssign
            key={tagWriterVersion}
            baseUrl={baseUrl}
            role={role}
            target={{ id: record.id, name: record.name }}
            writeLabel="Write new NFC tag"
            onBusyChange={(writing) => {
              if (writing) setTagWriterVisible(true);
              recordWriter.onBusyChange(writing);
            }}
            onOfflineConfirmed={recordWriter.onOfflineConfirmed}
            onConfirmed={pet.reload}
            onDone={() => {
              setTagWriterVisible(false);
              setTagWriterVersion((version) => version + 1);
            }}
          />
        ) : null}
        {!live && canManageTags && offlineTagRule.canLink ? (
          <OfflineTagLink
            baseUrl={baseUrl}
            role={role}
            target={{ petId: record.id }}
            petName={record.name}
            onQueued={() => setDraftMediaRev((v) => v + 1)}
          />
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
            key={replacement.oldTagId}
            replacement={replacement}
            baseUrl={baseUrl}
            role={role}
            target={{ id: record.id, name: record.name }}
            onConfirmed={pet.reload}
            onDone={() => setReplacement(null)}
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
              .filter((tag) => tag.id !== replacement?.oldTagId)
              .map((tag) => (
                <TagActions
                  key={tag.id}
                  tag={tag}
                  identity={identity}
                  onChanged={() => pet.reload()}
                  onReplacementRequested={setReplacement}
                  canWriteNew={canWriteTag}
                />
              ))
          : null}
      </View>

      {/*
        Archiving last, as it is on the console's page: it is the heaviest
        thing on the screen and belongs after everything somebody came here to
        read.
      */}
      {!live && canEditRecords ? (
        <OfflineRecordChange kind="pet" record={record} role={role} identity={identity} />
      ) : null}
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
  id: requestedId,
  baseUrl,
  role,
  onOpenPet,
  onOpenOwner,
  onShowOnMap,
  onRecordLocation,
  onAddPet,
  onSyncNow,
  onRemoved,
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
  onSyncNow?: () => void;
  onRemoved?: (summary: string) => void;
}) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const { scope: ownerScope, session } = useSession();
  const outbox = useOutboxSnapshot();
  const outboxItems = outbox?.items ?? [];
  const draft = findOwnerDraft(outboxItems, requestedId);
  const id = draft?.entityId ?? requestedId;
  const { data: barangays } = useBarangayList(identity);
  const canSeeExact = viewerCan(session, role, "view_exact_location");
  const canViewAggregateMap = viewerCan(session, role, "view_aggregate_map");
  const canEditRecords = viewerCan(session, role, "edit_verified_records");
  const canRegister = viewerCan(session, role, "register_records");
  const owner = useBrowse(
    async () =>
      draft && !draft.entityId
        ? { kind: "offline" as const, message: "Waiting to sync." }
        : withSavedCopy(ownerScope, "owner", id, async () => fetchOwner(id, await identity())),
    [identity, id, ownerScope, draft?.entityId],
  );
  /*
    The console's "Possible duplicate record" on a household's page: the same
    similarity lookup, excluding this household itself.
  */
  const first = owner.data?.record.firstName ?? "";
  const last = owner.data?.record.lastName ?? "";
  const similar = useBrowse(
    async () =>
      canRegister && first && last && !(draft && !draft.entityId)
        ? fetchSimilarOwners(first, last, await identity(), id)
        : { kind: "ok" as const, data: { rows: [] } },
    [identity, id, first, last, canRegister, draft?.entityId],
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
  const [editingDraft, setEditingDraft] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const scrollTop = useScrollTop();

  function confirmRemoveOwnerDraft() {
    if (!draft) return;
    void (async () => {
      const [photos, links] = await Promise.all([
        pendingPhotos().catch(() => []),
        tagLinks().catch(() => []),
      ]);
      const counts = removalCountsFor(draft.localId, outboxItems, photos, links);
      Alert.alert(`Remove ${draft.name}?`, describeRemovalWarning(counts), [
        { text: "Keep", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => {
            void (async () => {
              const res = await discard(draft.localId);
              if (res.kind === "discarded") {
                await discardPhotosFor(res.petOperationIds);
                await discardTagLinksFor(res.petOperationIds);
                onRemoved?.(`${draft.name} removed from this phone.`);
              } else {
                setSaved(
                  "This capture is being sent or has already synced. Refresh and try again.",
                );
              }
            })();
          },
        },
      ]);
    })();
  }

  const hasServerOwner = Boolean(owner.data) && (!draft || Boolean(draft.entityId));
  if (draft && (!draft.entityId || (!hasServerOwner && owner.problem?.kind !== "refused"))) {
    const draftPets = petsOfOwnerDraft(outboxItems, draft.localId, draft.entityId);
    const resolvedBarangay =
      (draft.barangayId
        ? (barangays?.rows.find((b) => b.id === draft.barangayId)?.name ??
          draft.barangayName ??
          CDO_BARANGAYS.find((b) => b.id === draft.barangayId)?.name)
        : null) ?? null;

    return (
      <View style={{ gap: 16 }}>
        {draft.state === "failed" && draft.needsAttention ? (
          <Banner tone="bad" title="Sync refused — kept on this phone">
            <Text style={styles.bodyText}>
              {draft.lastError ??
                reasonText(draft.reason ?? undefined) ??
                "The server refused this capture."}
            </Text>
          </Banner>
        ) : draft.state === "synced" ? (
          <Banner tone="ok" title="Synced — loading latest server record">
            <Text style={styles.bodyText}>
              This household is now in the register. Loading the latest details from the office.
            </Text>
          </Banner>
        ) : (
          <Banner
            tone={draft.state === "syncing" ? "info" : "warn"}
            title={
              draft.state === "syncing"
                ? "Syncing to the office…"
                : "Saved on this phone, waiting to sync"
            }
          >
            <Text style={styles.bodyText}>
              {draft.state === "syncing"
                ? "This capture is being sent now. Editing waits for the send to finish."
                : "Everything entered is kept safely on this phone and will send automatically when there is signal."}
            </Text>
          </Banner>
        )}

        <PageHeader title={draft.name}>{draft.addressLine ?? "No address recorded"}</PageHeader>

        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Badge tone="warning" mark="ring">
            {draft.editedAt ? "Edited, waiting to sync" : "Waiting to sync"}
          </Badge>
        </View>

        {saved ? (
          <Banner tone="ok" title="Saved">
            <Text style={styles.bodyText}>{saved}</Text>
          </Banner>
        ) : null}

        {editingDraft ? (
          <DraftOwnerEditForm
            draft={draft}
            baseUrl={baseUrl}
            role={role}
            scope={ownerScope ?? undefined}
            capabilities={session?.capabilities ?? null}
            identity={identity}
            onCancel={() => setEditingDraft(false)}
            onSaved={(res: EditCaptureResult) => {
              setEditingDraft(false);
              setSaved(describeEditResult(res));
              onSyncNow?.();
              scrollTop();
            }}
          />
        ) : (
          <Card>
            <CardTitle>Contact</CardTitle>
            <Detail label="First name" value={draft.firstName} />
            <Detail label="Middle name" value={draft.middleName} />
            <Detail label="Last name" value={draft.lastName} />
            <Detail label="Contact number" value={draft.contactNumber} />
            <Detail label="Email" value={draft.email} />
            <Detail label="Street address" value={draft.addressLine} />
            <Detail label="Barangay" value={resolvedBarangay} />
            {draft.contactNumber ? (
              <Button
                label="Call this household"
                variant="secondary"
                onPress={() => {
                  void Linking.openURL(`tel:${draft.contactNumber!.replace(/[^+\d]/g, "")}`);
                }}
              />
            ) : null}
            {draft.editHistory.length > 0 ? (
              <Hint>
                {`${draft.editHistory.length} offline edit${draft.editHistory.length === 1 ? "" : "s"} saved · last edited ${new Date(draft.editHistory[draft.editHistory.length - 1]!.savedAt).toLocaleString()}`}
              </Hint>
            ) : null}
            {canEditRecords && draft.reason !== "forbidden" && draft.state !== "synced" ? (
              <Button
                label="Edit"
                variant="secondary"
                onPress={() => {
                  setSaved(null);
                  setEditingDraft(true);
                }}
              />
            ) : null}
          </Card>
        )}

        {canRegister && onAddPet ? (
          <Button
            label="Add pet"
            icon="pets"
            onPress={() => onAddPet(draftOpenId(draft), draft.name)}
          />
        ) : null}

        <View style={{ gap: 8 }}>
          <SectionLabel>Animals</SectionLabel>
          {draftPets.length === 0 ? (
            <Card>
              <Hint>No animals queued for this household yet.</Hint>
            </Card>
          ) : (
            <Paged rows={draftPets} list={`owner-draft:${draft.localId}:pets`}>
              {(pets) => (
                <List>
                  {pets.map((pet, index) => (
                    <ListRow
                      key={pet.localId}
                      first={index === 0}
                      title={pet.name}
                      meta={[pet.breed, pet.color, pet.age].filter(Boolean).join(" · ")}
                      badges={
                        <Badge tone="warning" mark="ring">
                          {pet.editedAt ? "Edited, waiting to sync" : "Waiting to sync"}
                        </Badge>
                      }
                      onPress={() => onOpenPet(draftOpenId(pet))}
                    />
                  ))}
                </List>
              )}
            </Paged>
          )}
        </View>

        <View style={{ gap: 8 }}>
          <SectionLabel>Registered household location</SectionLabel>
          <Card>
            {draft.location ? (
              <>
                <Hint>Location saved on this phone, waiting to sync with the household.</Hint>
                <Detail label="Address" value={draft.addressLine} />
                {canSeeExact ? (
                  <>
                    <Detail
                      label="Coordinates"
                      value={`${formatCoordinate(draft.location.latitude)}, ${formatCoordinate(draft.location.longitude)}${draft.location.accuracyM != null ? ` · ±${Math.round(draft.location.accuracyM)} m` : ""}`}
                    />
                    <View style={{ marginTop: 10 }}>
                      <Button
                        label="Directions"
                        icon="map"
                        variant="secondary"
                        onPress={() =>
                          void Linking.openURL(
                            openDirectionsUrl(draft.location!.latitude, draft.location!.longitude),
                          )
                        }
                      />
                    </View>
                  </>
                ) : (
                  <Hint>Exact locations are shown only to staff entitled to them.</Hint>
                )}
              </>
            ) : (
              <>
                <Hint>No household location captured yet.</Hint>
                {(canRegister || canEditRecords) && onRecordLocation && !draft.entityId ? (
                  <Button
                    label="Record location"
                    icon="map"
                    onPress={() => onRecordLocation(draft.localId, draft.name)}
                  />
                ) : null}
              </>
            )}
          </Card>
        </View>

        {canEditRecords && draft.state !== "synced" && draft.state !== "syncing" ? (
          <Button
            label="Remove waiting capture"
            variant="secondary"
            onPress={confirmRemoveOwnerDraft}
          />
        ) : null}
      </View>
    );
  }

  if (owner.problem && !owner.data) return <Problem problem={owner.problem} />;
  if (!owner.data) return <EmptyState title="Loading the record…" />;

  const rawRecord = owner.data.record;
  const savedAt = owner.data.savedAt;
  /** A saved copy is read-only, except for adding an animal, which queues. */
  const live = savedAt === null;
  const record = live ? rawRecord : applyPendingChangesToOwnerDetail(rawRecord, outboxItems);
  const queuedPetsForOwner = unshown(
    petDrafts(outboxItems).filter((p) => p.ownerId === record.id),
    new Set(record.pets.map((p) => p.id)),
  );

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
        {queuedPetsForOwner.length > 0 ? (
          <List title="Captured on this phone">
            {queuedPetsForOwner.map((pet, index) => (
              <ListRow
                key={pet.localId}
                first={index === 0}
                title={pet.name}
                meta={[pet.breed, pet.color, pet.age].filter(Boolean).join(" · ")}
                badges={
                  <Badge tone="warning" mark="ring">
                    {pet.editedAt ? "Edited, waiting to sync" : "Waiting to sync"}
                  </Badge>
                }
                onPress={() => onOpenPet(draftOpenId(pet))}
              />
            ))}
          </List>
        ) : null}
        {record.pets.length === 0 && queuedPetsForOwner.length === 0 ? (
          <Card>
            <Hint>
              {live
                ? "No animals are registered to this household."
                : "No animals of this household are saved on this phone."}
            </Hint>
          </Card>
        ) : record.pets.length > 0 ? (
          <Paged rows={record.pets} list={`owner:${record.id}:pets`}>
            {(pets) => (
              <List>
                {pets.map((pet, index) => (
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
          </Paged>
        ) : null}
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

      {!live && canEditRecords ? (
        <OfflineRecordChange kind="owner" record={record} role={role} identity={identity} />
      ) : null}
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
