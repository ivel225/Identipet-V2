import { useState } from "react";
import { Text } from "./text";
import { Banner, Button, Card, CardTitle, Field, Hint, useStyles } from "./ui";
import { setOwnerArchived, setPetArchived, type RequestIdentity } from "../api";

/**
 * Archive and restore, as the console presents them.
 *
 * Deliberately not styled as a delete button, and the word is never used: the
 * record is kept, its history stays intact, and it can be brought back.
 * Dressing it in red would make people hesitate to use it correctly and panic
 * when they do.
 *
 * The reason is optional, which is the register's own decision rather than a
 * shortcut taken here — somebody made to type something to get past a form
 * types "duplicate" whether or not it is one, and a trail full of that is less
 * honest than one that says nobody gave a reason.
 */
export function ArchiveCard({
  kind,
  id,
  name,
  archivedAt,
  archiveReason,
  identity,
  onChanged,
}: {
  kind: "pet" | "owner";
  id: string;
  name: string;
  archivedAt: string | null;
  archiveReason: string | null;
  identity: () => Promise<RequestIdentity>;
  onChanged: () => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function apply(archived: boolean) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const call = kind === "pet" ? setPetArchived : setOwnerArchived;
      const result = await call(id, archived, reason, await identity());

      if (result.kind === "saved") {
        setReason("");
        setOpen(false);
        onChanged();
      } else {
        setProblem(result.message);
      }
    } finally {
      setBusy(false);
    }
  }

  if (archivedAt) {
    return (
      <Card>
        <CardTitle>This record is archived</CardTitle>
        <Hint>
          Archived {archivedAt.slice(0, 10)}. It does not appear in searches, but it is retained and
          still referenced by its scan and audit history.
        </Hint>
        {archiveReason ? <Hint>Reason: {archiveReason}</Hint> : null}

        {problem ? (
          <Banner tone="bad" title="Not restored">
            <Text style={styles.bodyText}>{problem}</Text>
          </Banner>
        ) : null}

        <Button label="Restore" variant="secondary" onPress={() => void apply(false)} busy={busy} />
      </Card>
    );
  }

  if (!open) {
    return (
      <>
        {problem ? (
          <Banner tone="bad" title="Not archived">
            <Text style={styles.bodyText}>{problem}</Text>
          </Banner>
        ) : null}
        <Button
          label={`Archive this ${kind === "pet" ? "animal" : "household"}`}
          variant="secondary"
          onPress={() => {
            setProblem(null);
            setOpen(true);
          }}
        />
      </>
    );
  }

  return (
    <Card>
      <CardTitle>Archive {name}</CardTitle>
      <Hint>
        {kind === "pet"
          ? "The record stops appearing in searches. It is not deleted — its vaccination, tag and scan history all reference it, and it can be restored. Any live collar tag is deactivated at the same time."
          : "The record stops appearing in searches. It is not deleted — its history still references it, and it can be restored. A household with animals still registered to it cannot be archived."}
      </Hint>

      {problem ? (
        <Banner tone="bad" title="Not archived">
          <Text style={styles.bodyText}>{problem}</Text>
        </Banner>
      ) : null}

      <Field
        label="Reason"
        value={reason}
        onChangeText={setReason}
        multiline
        hint="Optional. Left blank, the entry records who archived it and when."
      />

      <Button label="Archive" onPress={() => void apply(true)} busy={busy} />
      <Button label="Cancel" variant="secondary" onPress={() => setOpen(false)} disabled={busy} />
    </Card>
  );
}
