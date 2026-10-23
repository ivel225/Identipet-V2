import { useEffect, useMemo, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { Text } from "../components/text";
import { Banner, Button, Card, CardTitle, Hint, useStyles } from "../components/ui";
import { clearCompleted, discard, type QueueItem } from "../outbox";
import { discardPhotosFor, referencedPetOperations } from "../photos";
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
export function QueueScreen({ outbox }: { outbox: OutboxState }) {
  const { session } = useSession();
  const styles = useStyles();
  const theme = useTheme();
  const rowStyles = useMemo(() => makeRowStyles(theme), [theme.scheme]);
  const { snapshot: snap, status, online, syncing } = outbox;

  const live = snap.items.filter((i) => i.status !== "done");
  const done = snap.items.filter((i) => i.status === "done");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  /* Collar tags chosen at registration, waiting for their animal to land. */
  const [links, setLinks] = useState<QueuedTagLink[]>([]);
  /* Blank tags numbered here with no signal: waiting, refused, or renumbered. */
  const [numbered, setNumbered] = useState<OfflineTag[]>([]);
  useEffect(() => {
    void tagLinks().then(setLinks);
    void offlineTags().then(setNumbered);
  }, [snap]);
  const renumbered = numbered.filter((tag) => tag.renumbered && !tag.acknowledged);
  /** Queued while this person was signed in here, or before owners were recorded. */
  const isMine = (owner: QueueOwner | undefined) =>
    sendableBy(owner, { profileId: session?.profileId, baseUrl: queueOwner()?.baseUrl ?? "" });
  const waiting = numbered.filter((tag) => !(tag.renumbered && !tag.acknowledged));

  /** Losing a numbering loses the code on its collar, so it is asked first. */
  function confirmDiscardTag(tag: OfflineTag) {
    Alert.alert(
      `Discard tag ${tag.proposedLabel}?`,
      (isMine(tag.owner)
        ? ""
        : `It was numbered by ${tag.owner?.displayName}. Discard it only if they can no longer sign in on this phone. `) +
        (tag.stage === "prepared"
          ? "Nothing was written to a tag yet. This cannot be undone."
          : "Its code is only on this phone. A collar already written with it will not scan until it is numbered again. This cannot be undone."),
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
    const dependents = live.filter(
      (other) =>
        (other.operation as { ownerClientOperationId?: string }).ownerClientOperationId === id,
    ).length;

    // Somebody else's: say whose, so it is only discarded if they cannot come back.
    const foreign = isMine(item.owner)
      ? ""
      : `It was captured by ${item.owner?.displayName}. Discard it only if they can no longer sign in on this phone. `;
    Alert.alert(
      `Discard ${label}?`,
      foreign +
        (dependents > 0
          ? `It has not been sent. Its ${dependents} queued ${dependents === 1 ? "item goes" : "items go"} too. This cannot be undone.`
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
                  text: "That is being sent right now. Try again in a moment.",
                });
              } else if (result.kind === "others_depend") {
                setNote({
                  ok: false,
                  text: `${result.owner} queued something for this household. They need to sign in and send or discard it first.`,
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
            {snap.pending} waiting · {snap.failed} retrying · {snap.rejected} need attention
          </Text>
        </Banner>

        {outbox.photosWaiting > 0 ? (
          <Hint>
            {outbox.photosWaiting} photograph{outbox.photosWaiting === 1 ? "" : "s"} waiting. Each
            one sends after the animal it belongs to reaches the office.
          </Hint>
        ) : null}

        <Button
          label={online ? "Sync now" : "Offline — cannot sync"}
          onPress={() => void outbox.syncNow()}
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
              await clearCompleted(referenced);
              await outbox.refresh();
            }}
          />
        ) : null}
      </Card>

      <Card>
        <CardTitle>Queue</CardTitle>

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
          <Banner tone={note.ok ? "ok" : "warn"} title={note.ok ? "Discarded" : "Not discarded"}>
            <Text style={styles.bodyText}>{note.text}</Text>
          </Banner>
        ) : null}

        {live.map((item) => (
          <QueueRow
            key={item.operation.clientOperationId}
            item={item}
            // Another account's capture waits for them; it is not this person's to discard.
            foreignOwner={isMine(item.owner) ? undefined : item.owner?.displayName}
            onDiscard={(label) => confirmDiscard(item, label)}
          />
        ))}

        {links.length > 0 ? (
          <>
            <Text style={rowStyles.sectionLabel}>Collar tags to link</Text>
            {links.map((link) => (
              <View key={link.id} style={rowStyles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={rowStyles.name}>{link.label}</Text>
                  {isMine(link.owner) ? null : (
                    <Text style={rowStyles.status}>
                      Chosen by {link.owner?.displayName} · links when they sign in
                    </Text>
                  )}
                  <Text
                    style={[
                      rowStyles.status,
                      {
                        color:
                          link.status === "failed" ? theme.color.danger : theme.color.textMuted,
                      },
                    ]}
                  >
                    {link.status === "failed" ? "Not linked" : "Links once its animal is sent"}
                  </Text>
                  {link.lastError ? <Text style={rowStyles.error}>{link.lastError}</Text> : null}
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
            ))}
          </>
        ) : null}

        {waiting.length > 0 ? (
          <>
            <Text style={rowStyles.sectionLabel}>Tags numbered offline</Text>
            {waiting.map((tag) => (
              <View key={tag.id} style={rowStyles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={rowStyles.name}>{currentLabel(tag)}</Text>
                  <Text
                    style={[
                      rowStyles.status,
                      {
                        color: tag.sync === "failed" ? theme.color.danger : theme.color.textMuted,
                      },
                    ]}
                  >
                    {!isMine(tag.owner)
                      ? `Numbered by ${tag.owner?.displayName ?? "another account"} · sends when they sign in`
                      : tag.sync === "failed"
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
            ))}
          </>
        ) : null}

        {done.length > 0 ? (
          <>
            <Text style={rowStyles.sectionLabel}>Sent</Text>
            {done.map((item) => (
              <QueueRow key={item.operation.clientOperationId} item={item} />
            ))}
          </>
        ) : null}
      </Card>
    </View>
  );
}

function QueueRow({
  item,
  onDiscard,
  foreignOwner,
}: {
  item: QueueItem;
  /** Set when another account queued it: it waits for them to sign in. */
  foreignOwner?: string;
  /** Offered on anything not yet sent. */
  onDiscard?: (label: string) => void;
}) {
  const theme = useTheme();
  const rowStyles = useMemo(() => makeRowStyles(theme), [theme.scheme]);
  /*
    What this queued item is, in the words the person captured it in.

    A location has no name of its own — it belongs to a household whose own id
    does not exist yet — so it is described by what it is rather than left
    blank or labelled with a uuid nobody can read.
  */
  const label =
    item.operation.entity === "owner_draft"
      ? [item.operation.payload.firstName, item.operation.payload.lastName]
          .filter(Boolean)
          .join(" ")
      : item.operation.entity === "pet_draft"
        ? item.operation.payload.name
        : "Household location";

  const tone =
    item.status === "done"
      ? theme.color.success
      : item.status === "rejected"
        ? theme.color.danger
        : item.status === "failed"
          ? theme.color.warning
          : theme.color.textMuted;

  const statusText =
    item.status === "done"
      ? "Sent"
      : item.status === "rejected"
        ? "Needs attention"
        : item.status === "failed"
          ? `Retrying (attempt ${item.attempts})`
          : "Waiting to send";

  return (
    <View style={rowStyles.row}>
      <View style={{ flex: 1 }}>
        <Text style={rowStyles.name}>{label || "Untitled capture"}</Text>
        <Text style={[rowStyles.status, { color: tone }]}>{statusText}</Text>
        {foreignOwner ? (
          <Text style={rowStyles.status}>Captured by {foreignOwner} · sends when they sign in</Text>
        ) : null}
        {item.lastError ? <Text style={rowStyles.error}>{item.lastError}</Text> : null}
      </View>
      {onDiscard ? (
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
