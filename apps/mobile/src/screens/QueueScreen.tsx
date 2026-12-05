import { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import type { UserRole } from "@identipet/domain";
import { Text } from "../components/text";
import { Badge, Banner, Button, Card, CardTitle, Hint, useStyles } from "../components/ui";
import { Paged } from "../components/page-footer";
import { clearCompleted, discard, type QueueItem } from "../outbox";
import { reasonText } from "../field-access-copy";
import { viewerCan } from "../auth";
import { describeDelay, idsInOpenRuns } from "../sync-runs";
import { SyncBadge } from "../components/sync-badge";
import { CorrectCapture, canCorrect } from "../components/correct-capture";
import { describeIdentification } from "../components/identified-later";
import { ago } from "../use-saved-records";
import { useIdentity } from "../use-register";
import { describeRemovalWarning, removalCountsFor } from "../local-records";
import {
  discardPhotosFor,
  pendingPhotos,
  referencedPetOperations,
  type QueuedPhoto,
} from "../photos";
import {
  discardTagLink,
  discardTagLinksFor,
  referencedTagLinkOperations,
  tagLinks,
  type QueuedTagLink,
} from "../tag-links";
import { STATUS_TEXT, type OutboxState } from "../useOutbox";
import {
  acknowledgeRenumber,
  currentLabel,
  discardOfflineTag,
  offlineTags,
  type OfflineTag,
} from "../offline-tags";
import { useTheme } from "../use-theme";
import { useSession } from "../use-session";
import { queueOwner, sendableBy, type QueueOwner } from "../queue-owner";
import type { Theme } from "../theme";

/**
 * The outbox, made visible.
 *
 * Field staff need to know whether what they captured actually left the
 * device. A silent queue is how a day's work disappears without anyone
 * noticing until an audit.
 */
export function QueueScreen({
  outbox,
  role,
  baseUrl,
  onOpenOwner,
  onOpenPet,
}: {
  outbox: OutboxState;
  role?: UserRole;
  baseUrl?: string;
  onOpenOwner?: (ownerId: string) => void;
  onOpenPet?: (petId: string) => void;
}) {
  const { session } = useSession();
  const canRegister =
    session || role ? viewerCan(session, role ?? "field_personnel", "register_records") : true;
  const identity = useIdentity(baseUrl ?? outbox.scope.deployment, role ?? "field_personnel");
  const styles = useStyles();
  const theme = useTheme();
  const rowStyles = useMemo(() => makeRowStyles(theme), [theme.scheme]);
  const { snapshot: snap, status, online, syncing } = outbox;

  const live = snap.items.filter((i) => i.state !== "synced");
  const done = snap.items.filter((i) => i.state === "synced");
  const failedPetOps = new Set(
    snap.items
      .filter(
        (i) =>
          i.operation.entity === "pet_draft" && i.state === "failed" && i.needsAttention === true,
      )
      .map((i) => i.operation.clientOperationId),
  );
  const [note, setNote] = useState<{ ok: boolean; text: string; title?: string } | null>(null);
  /** The refused capture whose fix-and-resend form is open, if any. */
  const [fixing, setFixing] = useState<string | null>(null);

  const [photos, setPhotos] = useState<QueuedPhoto[]>([]);
  /* Collar tags chosen at registration, waiting for their animal to land. */
  const [links, setLinks] = useState<QueuedTagLink[]>([]);
  /* Blank tags numbered here with no signal: waiting, refused, or renumbered. */
  const [numbered, setNumbered] = useState<OfflineTag[]>([]);
  useEffect(() => {
    void pendingPhotos().then(setPhotos);
    void tagLinks().then(setLinks);
    void offlineTags().then(setNumbered);
  }, [snap]);
  /** Queued while this person was signed in here, or before owners were recorded. */
  const isMine = (owner: QueueOwner | undefined) =>
    sendableBy(owner, { profileId: session?.profileId, baseUrl: queueOwner()?.baseUrl ?? "" });
  // Only this account's renumbered tags: another officer's labels are theirs to see.
  const renumbered = numbered.filter(
    (tag) => isMine(tag.owner) && tag.renumbered && !tag.acknowledged,
  );
  /*
    Another account's tags and links stay on this phone for that account, but
    their contents are not shown here — only how many there are.
  */
  const otherAccounts =
    links.filter((l) => !isMine(l.owner)).length + numbered.filter((t) => !isMine(t.owner)).length;
  const myLinks = links.filter((l) => isMine(l.owner));
  const waiting = numbered.filter(
    (tag) => isMine(tag.owner) && !(tag.renumbered && !tag.acknowledged),
  );

  /** Losing a numbering loses the code on its collar, so it is asked first. */
  function confirmDiscardTag(tag: OfflineTag) {
    Alert.alert(
      `Discard tag ${tag.proposedLabel}?`,
      tag.stage === "prepared"
        ? "Nothing was written to a tag yet. This cannot be undone."
        : "Its code is only on this phone. A collar already written with it will not scan until it is numbered again. This cannot be undone.",
      [
        { text: "Keep", style: "cancel" },
        {
          text: "Discard",
          style: "destructive",
          onPress: () => {
            void discardOfflineTag(tag.id).then(async (dropped) => {
              if (!dropped) {
                setNote({
                  ok: false,
                  text: `Tag ${tag.proposedLabel} is being sent right now. Try again in a moment.`,
                });
              }
              setNumbered(await offlineTags());
            });
          },
        },
      ],
    );
  }

  /*
    Discarding a capture before it is sent.

    Asked first, because it cannot be undone — the capture exists nowhere else.
    A household's queued animals and location go with it: they reach the server
    THROUGH the household's operation, and would only fail without it.
  */
  function confirmDiscard(item: QueueItem, label: string) {
    const id = item.operation.clientOperationId;
    const counts = removalCountsFor(id, snap.items, photos, links);
    const countWarning = describeRemovalWarning(counts);

    Alert.alert(
      `Discard ${label}?`,
      (item.attempts > 0
        ? "It was sent before and the server confirmed it does not have it. "
        : "") +
        (countWarning
          ? `It has not been sent. ${countWarning} This cannot be undone.`
          : "It has not been sent. This cannot be undone."),
      [
        { text: "Keep", style: "cancel" },
        {
          text: "Discard",
          style: "destructive",
          onPress: () => {
            void (async () => {
              const result = await discard(id);
              if (result.kind === "discarded") {
                await discardPhotosFor(result.petOperationIds);
                await discardTagLinksFor(result.petOperationIds);
                setNote({
                  ok: true,
                  text:
                    result.count > 1
                      ? `Discarded ${label} and ${result.count - 1} more.`
                      : `Discarded ${label}.`,
                });
              } else if (result.kind === "sending") {
                setNote({
                  ok: false,
                  text: "That is being sent, or was sent and its receipt has not arrived. It cannot be discarded until the server answers.",
                });
              } else if (result.kind === "sent") {
                setNote({
                  ok: false,
                  text: "That already reached the office. Archive it from its record instead.",
                });
              }
              await outbox.refresh();
            })();
          },
        },
      ],
    );
  }

  return (
    <View style={{ gap: 16 }}>
      <Card>
        <CardTitle>Sync status</CardTitle>

        <Banner
          tone={
            status === "online"
              ? "ok"
              : status === "offline" || status === "pending"
                ? "warn"
                : status === "syncing"
                  ? "info"
                  : "bad"
          }
          title={STATUS_TEXT[status]}
        >
          <Text style={styles.bodyText}>
            {`Pending ${snap.pending} · Syncing ${snap.syncing} · Synced ${snap.synced} · Failed ${snap.failed}`}
            {snap.needsAttention > 0 ? ` (${snap.needsAttention} need attention)` : ""}
          </Text>
        </Banner>

        {snap.storageProblem ? (
          <Banner tone="bad" title="Stored work could not be read">
            <Text style={styles.bodyText}>{snap.storageProblem}</Text>
          </Banner>
        ) : null}

        {outbox.totals.locations + outbox.totals.tagLinks + outbox.totals.offlineTags > 0 ? (
          <Hint>
            {`Also waiting: ${outbox.totals.locations} household location(s), ${outbox.totals.tagLinks} tag link(s), ${outbox.totals.offlineTags} offline-numbered tag(s).`}
          </Hint>
        ) : null}

        <Hint>
          {outbox.lastSuccessAt
            ? `Last confirmed by the office ${ago(Date.parse(outbox.lastSuccessAt))}.`
            : "Nothing confirmed by the office yet on this phone."}
        </Hint>

        {outbox.runs[0] ? (
          <View style={{ gap: 4 }}>
            <Text style={rowStyles.sectionLabel}>Since the connection came back</Text>
            <Text style={styles.bodyText}>
              {outbox.runs[0].status === "nothing_to_sync"
                ? "Nothing to sync."
                : `${outbox.runs[0].confirmed} of ${outbox.runs[0].backlog} confirmed · ${outbox.runs[0].attempts} attempt(s)${outbox.runs[0].lateAdded ? ` · ${outbox.runs[0].lateAdded} added since, counted separately` : ""}`}
            </Text>
            <Text
              style={styles.bodyText}
            >{`Reconnect delay: ${describeDelay(outbox.runs[0])}`}</Text>
            {outbox.runs[0].reasons.length > 0 ? (
              <Hint>{outbox.runs[0].reasons.join(" · ")}</Hint>
            ) : null}
          </View>
        ) : null}

        {outbox.photosWaiting > 0 ? (
          <Hint>
            {outbox.photosWaiting} photograph{outbox.photosWaiting === 1 ? "" : "s"} waiting. Each
            one sends after the animal it belongs to reaches the office.
          </Hint>
        ) : null}

        <Button
          label={online ? "Sync now" : "Offline — cannot sync"}
          onPress={() => void outbox.syncNow({ retryNow: true })}
          disabled={!online}
          busy={syncing}
        />

        {done.length > 0 ? (
          <Button
            label={`Clear ${done.length} sent`}
            variant="secondary"
            onPress={async () => {
              // Keep the entries a queued photograph still points at. A picture
              // is keyed to its animal's operation id and reads the server id
              // back from this queue, so clearing that row first would leave
              // the photograph with no way to say which animal it belongs to.
              // And the ones a waiting collar-tag link still needs, for the same reason.
              const referenced = await referencedPetOperations();
              for (const id of await referencedTagLinkOperations()) referenced.add(id);
              // And what an unfinished reconnect run still measures.
              try {
                await clearCompleted(referenced, outbox.scope, await idsInOpenRuns(outbox.scope));
                await outbox.refresh();
              } catch {
                setNote({ ok: false, text: "Could not clear sent work. Try again." });
              }
            }}
          />
        ) : null}
      </Card>

      <Card>
        <CardTitle>Saved on this phone</CardTitle>

        {live.length === 0 && done.length === 0 ? (
          <Hint>Nothing captured yet. Anything you save offline appears here.</Hint>
        ) : null}

        {/*
          First, and until acknowledged: a tag whose ID another phone synced
          first now has a different one, and the plastic is wrong until
          somebody writes the new ID on it. The chip is unaffected.
        */}
        {renumbered.map((tag) => (
          <Banner
            key={tag.id}
            tone="warn"
            title={`Write ${currentLabel(tag)} on tag ${tag.proposedLabel}`}
          >
            <Text style={styles.bodyText}>
              Another phone registered {tag.proposedLabel} first, so this tag is now{" "}
              {currentLabel(tag)}. Write {currentLabel(tag)} on the tag where it says{" "}
              {tag.proposedLabel}. The chip does not change and scans as before.
            </Text>
            <Button
              label={`I have written ${currentLabel(tag)} on it`}
              variant="secondary"
              onPress={() => {
                void acknowledgeRenumber(tag.id).then(() => offlineTags().then(setNumbered));
              }}
            />
          </Banner>
        ))}

        {note ? (
          <Banner
            tone={note.ok ? "ok" : "warn"}
            title={note.title ?? (note.ok ? "Discarded" : "Not discarded")}
          >
            <Text style={styles.bodyText}>{note.text}</Text>
          </Banner>
        ) : null}

        {otherAccounts > 0 ? (
          <Hint>
            {`${otherAccounts} item(s) queued under another account wait on this phone. They are sent when that person signs in here.`}
          </Hint>
        ) : null}

        {(() => {
          const openTargetFor = (item: QueueItem): (() => void) | undefined => {
            const op = item.operation;
            if (op.entity === "owner_draft") {
              return onOpenOwner
                ? () => onOpenOwner(item.entityId ?? op.clientOperationId)
                : undefined;
            }
            if (op.entity === "pet_draft") {
              return onOpenPet ? () => onOpenPet(item.entityId ?? op.clientOperationId) : undefined;
            }
            if (op.entity === "owner_update" || op.entity === "owner_archive") {
              return onOpenOwner ? () => onOpenOwner(op.ownerId) : undefined;
            }
            if (op.entity === "pet_update" || op.entity === "pet_archive") {
              return onOpenPet ? () => onOpenPet(op.petId) : undefined;
            }
            if (op.entity === "household_location") {
              const targetId =
                ("ownerId" in op && op.ownerId) ||
                ("ownerClientOperationId" in op ? op.ownerClientOperationId : undefined);
              return targetId && onOpenOwner ? () => onOpenOwner(targetId) : undefined;
            }
            return undefined;
          };
          return (
            <>
              <Paged rows={live} list="queue:waiting">
                {(page) =>
                  page.map((item) =>
                    fixing === item.operation.clientOperationId ? (
                      <CorrectCapture
                        key={item.operation.clientOperationId}
                        item={item}
                        scope={outbox.scope}
                        role={role ?? "field_personnel"}
                        identity={identity}
                        onCancel={() => setFixing(null)}
                        onDone={(label) => {
                          setFixing(null);
                          setNote({
                            ok: true,
                            title: "Corrected",
                            text: `${label || "The capture"} was corrected and is sent with the queue.`,
                          });
                          void outbox.refresh().then(() => outbox.syncNow());
                        }}
                      />
                    ) : (
                      <QueueRow
                        key={item.operation.clientOperationId}
                        item={item}
                        canRegister={canRegister}
                        onOpen={openTargetFor(item)}
                        onDiscard={(label) => confirmDiscard(item, label)}
                        onFix={
                          canCorrect(item, canRegister)
                            ? () => setFixing(item.operation.clientOperationId)
                            : undefined
                        }
                      />
                    ),
                  )
                }
              </Paged>
            </>
          );
        })()}

        {myLinks.length > 0 ? (
          <>
            <Text style={rowStyles.sectionLabel}>Collar tags to link</Text>
            <Paged rows={myLinks} list="queue:links">
              {(page) =>
                page.map((link) => {
                  const blocked =
                    link.status === "pending" &&
                    Boolean(
                      link.petClientOperationId && failedPetOps.has(link.petClientOperationId),
                    );
                  return (
                    <View key={link.id} style={rowStyles.row}>
                      <View style={{ flex: 1 }}>
                        <Text style={rowStyles.name}>{link.label}</Text>
                        <Text
                          style={[
                            rowStyles.status,
                            {
                              color:
                                link.status === "failed" || blocked
                                  ? theme.color.danger
                                  : theme.color.textMuted,
                            },
                          ]}
                        >
                          {link.status === "failed"
                            ? "Not linked"
                            : blocked
                              ? "Blocked — its animal could not be registered"
                              : link.petId
                                ? `Links to ${link.petName ?? "the animal"} when there is a signal`
                                : "Links once its animal is sent"}
                        </Text>
                        {link.lastError ? (
                          <Text style={rowStyles.error}>{link.lastError}</Text>
                        ) : null}
                      </View>
                      <Button
                        label="Discard"
                        accessibilityLabel={`Discard tag link for ${link.label}`}
                        variant="secondary"
                        inline
                        compact
                        onPress={() => {
                          void discardTagLink(link.id).then(() => tagLinks().then(setLinks));
                        }}
                      />
                    </View>
                  );
                })
              }
            </Paged>
          </>
        ) : null}

        {waiting.length > 0 ? (
          <>
            <Text style={rowStyles.sectionLabel}>Tags numbered offline</Text>
            <Paged rows={waiting} list="queue:tags">
              {(page) =>
                page.map((tag) => (
                  <View key={tag.id} style={rowStyles.row}>
                    <View style={{ flex: 1 }}>
                      <Text style={rowStyles.name}>{currentLabel(tag)}</Text>
                      <Text
                        style={[
                          rowStyles.status,
                          {
                            color:
                              tag.sync === "failed" ? theme.color.danger : theme.color.textMuted,
                          },
                        ]}
                      >
                        {tag.sync === "failed"
                          ? "Not registered"
                          : tag.stage === "prepared"
                            ? "Not written to a tag"
                            : tag.stage === "writing"
                              ? "May have been written · sent as unconfirmed"
                              : tag.stage === "written"
                                ? "Written, not read back · waiting to send"
                                : "Waiting to send"}
                      </Text>
                      {tag.lastError ? <Text style={rowStyles.error}>{tag.lastError}</Text> : null}
                    </View>
                    {tag.sync !== "registered" ? (
                      <Button
                        label="Discard"
                        accessibilityLabel={`Discard tag ${tag.proposedLabel}`}
                        variant="secondary"
                        inline
                        compact
                        onPress={() => confirmDiscardTag(tag)}
                      />
                    ) : null}
                  </View>
                ))
              }
            </Paged>
          </>
        ) : null}

        {done.length > 0 ? (
          <>
            <Text style={rowStyles.sectionLabel}>Sent</Text>
            <Paged rows={done} list="queue:sent">
              {(page) =>
                page.map((item) => {
                  const op = item.operation;
                  const onOpen =
                    op.entity === "owner_draft" && onOpenOwner
                      ? () => onOpenOwner(item.entityId ?? op.clientOperationId)
                      : op.entity === "pet_draft" && onOpenPet
                        ? () => onOpenPet(item.entityId ?? op.clientOperationId)
                        : (op.entity === "owner_update" || op.entity === "owner_archive") &&
                            onOpenOwner
                          ? () => onOpenOwner(op.ownerId)
                          : (op.entity === "pet_update" || op.entity === "pet_archive") && onOpenPet
                            ? () => onOpenPet(op.petId)
                            : op.entity === "household_location" && onOpenOwner
                              ? (() => {
                                  const targetId =
                                    ("ownerId" in op && op.ownerId) ||
                                    ("ownerClientOperationId" in op
                                      ? op.ownerClientOperationId
                                      : undefined);
                                  return targetId ? () => onOpenOwner(targetId) : undefined;
                                })()
                              : undefined;
                  return (
                    <QueueRow
                      key={item.operation.clientOperationId}
                      item={item}
                      canRegister={canRegister}
                      onOpen={onOpen}
                    />
                  );
                })
              }
            </Paged>
          </>
        ) : null}
      </Card>
    </View>
  );
}

function QueueRow({
  item,
  canRegister = true,
  onOpen,
  onDiscard,
  onFix,
}: {
  item: QueueItem;
  canRegister?: boolean;
  onOpen?: () => void;
  /** Offered on anything not yet sent. */
  onDiscard?: (label: string) => void;
  /** Offered on a refused household or animal: fix it and send it again. */
  onFix?: () => void;
}) {
  const theme = useTheme();
  const rowStyles = useMemo(() => makeRowStyles(theme), [theme.scheme]);
  /*
    What this queued item is, in the words the person captured it in. A
    location and a scan log have no name of their own, so they say what they are.
  */
  const label =
    item.operation.entity === "owner_draft"
      ? [item.operation.payload.firstName, item.operation.payload.lastName]
          .filter(Boolean)
          .join(" ")
      : item.operation.entity === "pet_draft"
        ? item.operation.payload.name
        : item.operation.entity === "scan_event"
          ? `Tag scan, ${new Date(item.operation.capturedAt).toLocaleTimeString()}`
          : item.operation.entity === "pet_update" || item.operation.entity === "owner_update"
            ? `Edit to ${item.subjectName ?? "a register record"}`
            : item.operation.entity === "pet_archive" || item.operation.entity === "owner_archive"
              ? `Archive ${item.subjectName ?? "a register record"}`
              : "Household location";

  const detail = [
    `${item.attempts} attempt${item.attempts === 1 ? "" : "s"}`,
    reasonText(item.reason),
    item.receipt?.persistedAt
      ? `stored by the office ${new Date(item.receipt.persistedAt).toLocaleString()}`
      : null,
    item.localSavedAtUnknown ? "save time not recorded" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const edited =
    (Boolean(item.editedAt) ||
      item.operation.entity === "owner_update" ||
      item.operation.entity === "pet_update") &&
    item.state !== "synced";

  const body = (
    <>
      <Text style={rowStyles.name}>{label || "Untitled capture"}</Text>
      <View style={rowStyles.badges}>
        <SyncBadge state={item.state} needsAttention={Boolean(item.needsAttention)} />
        {edited ? (
          <Badge tone="info" mark="ring">
            Edited, waiting to sync
          </Badge>
        ) : null}
      </View>
      <Text style={rowStyles.status}>{detail}</Text>
      {item.lastError ? (
        <Text style={[rowStyles.error, item.state === "failed" && { color: theme.color.danger }]}>
          {item.lastError}
        </Text>
      ) : null}
      {item.identification ? (
        <Text style={rowStyles.status}>
          {describeIdentification(item.identification, canRegister)}
        </Text>
      ) : null}
      {item.correctedBy ? <Text style={rowStyles.error}>Corrected by a later capture.</Text> : null}
    </>
  );

  return (
    <View style={rowStyles.row}>
      {onOpen ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open ${label || "capture"}`}
          onPress={onOpen}
          style={{ flex: 1, gap: 2 }}
        >
          {body}
        </Pressable>
      ) : (
        <View style={{ flex: 1, gap: 2 }}>{body}</View>
      )}
      {onFix ? (
        <Button
          label="Fix"
          accessibilityLabel={`Fix and resend ${label || "this capture"}`}
          variant="secondary"
          inline
          compact
          onPress={onFix}
        />
      ) : null}
      {onDiscard && !item.correctedBy ? (
        <Button
          label="Discard"
          accessibilityLabel={`Discard ${label || "untitled capture"}`}
          variant="secondary"
          inline
          compact
          onPress={() => onDiscard(label || "this capture")}
        />
      ) : null}
    </View>
  );
}

export { reasonText };

/**
 * The queue's own rows, built from the theme like every other sheet here.
 *
 * This was a plain object evaluated once at module scope against the light
 * palette, so a dark-mode phone drew a light divider and near-black text on a
 * near-black card. The tone colours below have the same problem for the same
 * reason, which is why they are read from the hook rather than the constant.
 */
function makeRowStyles(t: Theme) {
  return StyleSheet.create({
    row: {
      flexDirection: "row",
      alignItems: "center",
      paddingVertical: t.space(3),
      borderBottomWidth: 1,
      borderBottomColor: t.color.border,
    },
    name: { fontWeight: "600", color: t.color.text },
    badges: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
    status: { fontSize: 12, marginTop: 2 },
    error: { fontSize: 12, color: t.color.textSubtle, marginTop: 2 },
    /* The shared micro-label voice, same as the web's SectionLabel. */
    sectionLabel: {
      fontSize: t.label.fontSize,
      fontWeight: t.label.fontWeight,
      letterSpacing: t.label.letterSpacing,
      textTransform: t.label.textTransform,
      color: t.color.textSubtle,
      marginTop: t.space(4),
    },
  });
}
