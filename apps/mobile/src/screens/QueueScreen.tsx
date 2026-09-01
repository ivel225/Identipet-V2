import { Text, View } from "react-native";
import { Banner, Button, Card, CardTitle, Hint, styles } from "../components/ui";
import { clearCompleted, type QueueItem } from "../outbox";
import { referencedPetOperations } from "../photos";
import { STATUS_TEXT, type OutboxState } from "../useOutbox";
import { theme } from "../theme";

/**
 * The outbox, made visible.
 *
 * Field staff need to know whether what they captured actually left the
 * device. A silent queue is how a day's work disappears without anyone
 * noticing until an audit.
 */
export function QueueScreen({ outbox }: { outbox: OutboxState }) {
  const { snapshot: snap, status, online, syncing } = outbox;

  const live = snap.items.filter((i) => i.status !== "done");
  const done = snap.items.filter((i) => i.status === "done");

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
              await clearCompleted(await referencedPetOperations());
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

        {live.map((item) => (
          <QueueRow key={item.operation.clientOperationId} item={item} />
        ))}

        {done.length > 0 ? (
          <>
            <Text style={rowStyles.sectionLabel}>SENT</Text>
            {done.map((item) => (
              <QueueRow key={item.operation.clientOperationId} item={item} />
            ))}
          </>
        ) : null}
      </Card>
    </View>
  );
}

function QueueRow({ item }: { item: QueueItem }) {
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
        {item.lastError ? <Text style={rowStyles.error}>{item.lastError}</Text> : null}
      </View>
    </View>
  );
}

const rowStyles = {
  row: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    paddingVertical: theme.space(3),
    borderBottomWidth: 1,
    borderBottomColor: theme.color.border,
  },
  name: { fontWeight: "600" as const, color: theme.color.text },
  status: { fontSize: 12, marginTop: 2 },
  error: { fontSize: 12, color: theme.color.textSubtle, marginTop: 2 },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "700" as const,
    color: theme.color.textSubtle,
    marginTop: theme.space(4),
  },
};
