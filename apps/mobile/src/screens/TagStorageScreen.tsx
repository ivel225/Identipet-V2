import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import type { UserRole } from "@identipet/domain";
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
  PageHeader,
  useStyles,
} from "../components/ui";
import { actOnTag, renameTagId } from "../api";
import { fetchStockAndKeep } from "../stock-cache";
import { useBrowse, useIdentity } from "../use-register";

/**
 * Blank tags the office has written and numbered, waiting for an animal.
 *
 * The field app could already ISSUE a tag — tap a blank one on the Scan tab
 * and it offers to link it — but had no way to see what stock exists. Somebody
 * carrying a bag of collars had to know the numbers from memory or from a
 * browser.
 *
 * LINKING still starts from the tag on purpose: you tap the physical collar,
 * the app reads its code, and the animal is chosen for the one in your hand.
 * Starting from a list and then hunting for the matching collar is how the
 * wrong tag gets written, and a written tag cannot be un-written.
 *
 * Removing one is the opposite case and belongs here, because it is about the
 * drawer rather than about an animal: a blank that was lost, damaged or
 * written twice should stop appearing as available stock. It is a
 * deactivation, not a delete — the code may still be on a chip somewhere, so
 * the row stays explainable, and the tag can be restored from the Archive. The
 * reason is optional here, as it is in the console: staff asked for that, and
 * an absent reason is recorded as absent rather than as an invented phrase.
 */
export function TagStorageScreen({ baseUrl, role }: { baseUrl: string; role: UserRole }) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  // Every read is also saved, for choosing a tag while registering offline.
  const tags = useBrowse(async () => fetchStockAndKeep(await identity()), [identity]);

  /* The tag being taken out of storage, and why. */
  const [removing, setRemoving] = useState<{ id: string; label: string } | null>(null);
  const [reason, setReason] = useState("");
  /*
    Correcting a tag's printed ID — the console's Tag ID editor on its Tag
    Storage page. The chip is untouched: the ID was never written to it, only
    printed on the plastic, so this is a correction to the register alone.
  */
  const [idDraft, setIdDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const rows = tags.data?.rows ?? [];

  async function saveId() {
    if (!removing || busy || idDraft.trim() === "" || idDraft.trim() === removing.label) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await renameTagId(removing.id, idDraft.trim(), await identity());
      setNote({ ok: result.kind === "renamed", text: result.message });
      if (result.kind === "renamed") {
        setRemoving({ ...removing, label: result.label });
        tags.reload();
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!removing || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await actOnTag(removing.id, "remove", { reason }, await identity());
      setNote({ ok: result.kind === "done", text: result.message });
      if (result.kind === "done") {
        setRemoving(null);
        setReason("");
        tags.reload();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Tag storage">Blank collar tags, numbered and not yet linked.</PageHeader>

      {tags.problem ? (
        <Banner
          tone={tags.problem.kind === "offline" ? "warn" : "bad"}
          title={tags.problem.kind === "offline" ? "No connection" : "Not available to you"}
        >
          <Text style={styles.bodyText}>{tags.problem.message}</Text>
        </Banner>
      ) : null}

      {note ? (
        <Banner tone={note.ok ? "ok" : "bad"} title={note.ok ? "Done" : "Not done"}>
          <Text style={styles.bodyText}>{note.text}</Text>
        </Banner>
      ) : null}

      {removing ? (
        <Card>
          <CardTitle>Tag {removing.label}</CardTitle>
          <Field
            label="Tag ID"
            value={idDraft}
            onChangeText={setIdDraft}
            placeholder="e.g. CDO-000001"
            autoCapitalize="none"
            hint="The ID printed on the plastic. Change it to match, then save."
          />
          <Button
            label="Save ID"
            variant="secondary"
            onPress={() => void saveId()}
            busy={busy}
            disabled={idDraft.trim() === "" || idDraft.trim() === removing.label}
          />
          <CardTitle>Remove from storage</CardTitle>
          <Hint>
            It stops appearing as available stock. It is not deleted — the code may still be on a
            chip, and the tag can be restored from the Archive.
          </Hint>
          <Field
            label="Reason"
            value={reason}
            onChangeText={setReason}
            multiline
            hint="Optional. Lost, damaged, written twice — whatever happened."
          />
          <Button label="Remove from storage" onPress={() => void remove()} busy={busy} />
          <Button
            label="Cancel"
            variant="secondary"
            onPress={() => {
              setRemoving(null);
              setReason("");
            }}
            disabled={busy}
          />
        </Card>
      ) : null}

      {tags.loading ? (
        <EmptyState title="Loading tag storage…" />
      ) : rows.length === 0 ? (
        <EmptyState title="No blank tags in storage">
          Tap a blank tag on the Scan tab to number and write one.
        </EmptyState>
      ) : (
        <>
          <List>
            {rows.map((tag, index) => (
              <ListRow
                key={tag.id}
                first={index === 0}
                icon="tags"
                title={tag.label}
                meta={`${tag.status}${tag.issuedAt ? ` · written ${tag.issuedAt.slice(0, 10)}` : ""}`}
                onPress={() => {
                  setNote(null);
                  setReason("");
                  setRemoving({ id: tag.id, label: tag.label });
                  setIdDraft(tag.label);
                }}
              />
            ))}
          </List>
          <Hint>
            {rows.length} blank {rows.length === 1 ? "tag" : "tags"} in storage. To link one, tap it
            on the Scan tab — the app reads its code and asks which animal it belongs to. Tap a row
            here to correct its printed ID or take it out of storage.
          </Hint>
        </>
      )}
    </View>
  );
}
