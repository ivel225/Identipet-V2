import { useRef, useState } from "react";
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
  SectionLabel,
  useStyles,
} from "../components/ui";
import { actOnTag, renameTagId } from "../api";
import { savedAgo, stockPageWithLocal } from "../stock-cache";
import { TagAssign } from "../components/tag-assign";
import { useBrowse, useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { PageFooter } from "../components/page-footer";
import { useListView, useLocalPage } from "../use-list-view";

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
  const { session } = useSession();
  const [writerVersion, setWriterVersion] = useState(0);
  /*
    One page of stock, asked of the server (20 rows), plus the tags numbered on
    this phone and not yet registered, which only this phone knows about. With
    no signal the page comes from the saved copy. The page survives Back.
  */
  const stockView = useListView("tags:stock", "");
  const fresh = useRef(false);
  const tags = useBrowse(async () => {
    const force = fresh.current;
    fresh.current = false;
    return stockPageWithLocal(await identity(), session?.profileId, stockView.page, { force });
  }, [identity, session?.profileId, stockView.page]);
  /* After this screen changes the stock, the offline copy is brought up to date too. */
  const reloadFresh = () => {
    fresh.current = true;
    tags.reload();
  };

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
  const waiting = tags.data?.local ?? [];
  const waitingPage = useLocalPage(waiting, "", "tags:stock:waiting");

  async function saveId() {
    if (!removing || busy || idDraft.trim() === "" || idDraft.trim() === removing.label) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await renameTagId(removing.id, idDraft.trim(), await identity());
      setNote({ ok: result.kind === "renamed", text: result.message });
      if (result.kind === "renamed") {
        setRemoving({ ...removing, label: result.label });
        reloadFresh();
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
        reloadFresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Tag storage">Collar tags waiting to be linked.</PageHeader>
      <TagAssign
        key={writerVersion}
        baseUrl={baseUrl}
        role={role}
        onConfirmed={reloadFresh}
        onDone={() => setWriterVersion((version) => version + 1)}
      />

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

      {tags.data?.offline ? (
        <Banner tone="warn" title="No connection">
          <Text style={styles.bodyText}>
            {tags.data.savedAt !== null
              ? `Showing the list saved ${savedAgo(tags.data.savedAt)} ago. It updates when there is a signal.`
              : "The office list has not been saved on this phone yet. Only tags numbered here are shown."}
          </Text>
        </Banner>
      ) : null}

      {tags.loading ? (
        <EmptyState title="Loading tag storage…" />
      ) : rows.length === 0 && waiting.length === 0 ? (
        <EmptyState title="No blank tags in storage">
          Use Write new tag to number a blank collar.
        </EmptyState>
      ) : (
        <>
          {waiting.length > 0 ? (
            <View style={{ gap: 8 }}>
              <SectionLabel>Waiting to sync · {waiting.length}</SectionLabel>
              <List>
                {waitingPage.rows.map((tag, index) => (
                  <ListRow
                    key={tag.id}
                    first={index === 0}
                    icon="tags"
                    title={tag.label}
                    meta={
                      tag.status === "active"
                        ? "Numbered on this phone · waiting to sync"
                        : "Written, not read back yet · waiting to sync"
                    }
                  />
                ))}
              </List>
              <PageFooter
                page={waitingPage.page}
                pageCount={waitingPage.pageCount}
                total={waitingPage.total}
                shown={waitingPage.rows.length}
                onPage={waitingPage.setPage}
              />
              <Hint>
                These were numbered on this phone with no signal. They reach the office, and can be
                linked or corrected here, once the phone syncs.
              </Hint>
            </View>
          ) : null}
          {rows.length > 0 && tags.data ? (
            <>
              <List>
                {rows.map((tag, index) => (
                  <ListRow
                    key={tag.id}
                    first={index === 0}
                    icon="tags"
                    title={tag.label}
                    meta={tag.status === "active" ? "Ready to link" : "Waiting for read-back"}
                    onPress={() => {
                      setNote(null);
                      setReason("");
                      setRemoving({ id: tag.id, label: tag.label });
                      setIdDraft(tag.label);
                    }}
                  />
                ))}
              </List>
              <PageFooter
                page={tags.data.page}
                pageCount={tags.data.pageCount}
                total={tags.data.total}
                shown={rows.length}
                onPage={stockView.setPage}
              />
              <Hint>
                {tags.data.total} blank {tags.data.total === 1 ? "tag" : "tags"} in storage. To link
                one, tap it on the Scan tab — the app reads its code and asks which animal it
                belongs to. Tap a row here to correct its printed ID or take it out of storage.
              </Hint>
            </>
          ) : null}
        </>
      )}
    </View>
  );
}
