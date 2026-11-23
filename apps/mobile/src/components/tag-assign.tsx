import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import { parseTagLabel, type DeviceTaggablePet, type UserRole } from "@identipet/domain";
import {
  currentLabel,
  markOfflineTagConfirmed,
  markOfflineTagNotWritten,
  markOfflineTagWriting,
  markOfflineTagWritten,
  nextProposedLabel,
  offlineTags,
  prepareOfflineTag,
  setOfflineTagLabel,
} from "../offline-tags";
import { savedStock } from "../stock-cache";
import {
  canRewriteResolution,
  idNeedsSave,
  idRefusedNote,
  occupiedTagReason,
  STOCK_ROW,
  type IssuedTag,
  type Stage,
} from "../tag-assign-stage";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint } from "./ui";
import { confirmWrittenTag, issueStockTag, renameTagId, resolveTag, searchPets } from "../api";
import { writeTagPayload } from "../nfc";
import { useSession } from "../use-session";
import { useTheme } from "../use-theme";
import { useUnsavedChanges } from "../unsaved";

/**
 * Write an ID to a blank tag, or rewrite an unrecognised one — on the phone.
 *
 * The screen opens straight onto the write step: the register reserves the
 * next Tag ID as soon as the card appears, so the person sees the ID, can
 * change it, can optionally pick the animal, and presses ONE button
 * ("Write to tag" / "Rewrite tag"), which then runs:
 *
 *   1. Save the edited Tag ID if it was changed.
 *   2. Write the code to the NFC chip and read it back from the chip.
 *   3. Confirm the verified read-back with IdentiPet (linking the chosen
 *      animal), or save confirmation offline — no second tap.
 *
 * Empty tags are simply written. A tag that already holds data is checked
 * with the register: only unrecognised data (unknown/malformed) may be
 * rewritten; active, stored, or inactive IdentiPet tags are refused.
 */

const PROMPT = "Hold the tag steady against the top back of your phone.";

type Note = { title: string; tone: "warn" | "bad" | "info"; text: string };

export function TagAssign({
  baseUrl,
  role,
  overwritePayload = null,
  onOfflineConfirmed,
  onDone,
}: {
  baseUrl: string;
  role: UserRole;
  /** Exact unrecognised payload already checked on Scan tab, if rewriting. */
  overwritePayload?: string | null;
  /** Called when an offline tag is written and confirmed so Queue updates. */
  onOfflineConfirmed?: () => void;
  onDone: () => void;
}) {
  const theme = useTheme();
  const { token, session } = useSession();

  const [stage, setStage] = useState<Stage>({ kind: "issuing", petId: STOCK_ROW });
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<DeviceTaggablePet[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const [lock, setLock] = useState(false);
  const [idDraft, setIdDraft] = useState("");
  /** Exact unrecognised chip payload that the user may overwrite. */
  const [pendingOverwrite, setPendingOverwrite] = useState<string | null>(overwritePayload);

  /* The issued code lives here and on the chip only. Leaving early loses it. */
  useUnsavedChanges(
    stage.kind === "writing"
      ? "The tag is being written. Keep holding it until the screen says it is confirmed."
      : stage.kind === "written" || stage.kind === "confirming"
        ? "The tag is written but not confirmed yet. Retry confirmation before leaving, or scan it on the Scan tab later."
        : null,
  );

  /*
    A ref, not state, because state is the thing that has not updated yet.
    Two calls inside one frame must never mint two payloads.
  */
  const issuing = useRef(false);
  const writingNow = useRef(false);

  async function identity() {
    return { baseUrl, role, accessToken: await token(baseUrl) };
  }

  const buttonLabel = pendingOverwrite !== null ? "Rewrite tag" : "Write to tag";

  /** Reserve the next Tag ID (and its chip code) as soon as the card opens. */
  async function prepare() {
    if (issuing.current) return;
    issuing.current = true;

    setNote(null);
    setStage({ kind: "issuing", petId: STOCK_ROW });
    try {
      const result = await issueStockTag(await identity());
      if (result.kind === "issued") {
        const issued: IssuedTag = {
          tagId: result.issued.tagId,
          label: result.issued.label,
          payload: result.issued.payload,
          petId: null,
          petName: null,
        };
        setIdDraft(issued.label ?? "");
        setStage({ kind: "ready", issued });
      } else if (result.kind === "offline" && !pendingOverwrite) {
        await numberOffline();
      } else if (result.kind === "offline") {
        setStage({ kind: "searching" });
        setNote({
          title: "No connection",
          tone: "warn",
          text: "Rewriting a tag that already holds data needs a connection, so IdentiPet can check it first. Connect and tap Try again.",
        });
      } else {
        setStage({ kind: "searching" });
        setNote({ title: "Could not prepare a Tag ID", tone: "bad", text: result.message });
      }
    } catch {
      setStage({ kind: "searching" });
      setNote({
        title: "Could not prepare a Tag ID",
        tone: "bad",
        text: "This phone could not reserve a Tag ID, so nothing was written to the tag. Tap Try again.",
      });
    } finally {
      issuing.current = false;
    }
  }

  useEffect(() => {
    void prepare();
    // Once, when the card opens. `key` on the parent remounts it per tag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * No signal: make the chip code here and propose the next ID this phone knows
   * of. It is saved before anything is written (offline-tags.ts).
   */
  async function numberOffline() {
    const known = [
      ...((await savedStock(baseUrl))?.rows.map((tag) => tag.label) ?? []),
      ...(await offlineTags()).map(currentLabel),
    ];
    if (!session) {
      setStage({ kind: "searching" });
      setNote({ title: "Signed out", tone: "warn", text: "Sign in again to write tags." });
      return;
    }
    const proposed = nextProposedLabel(known);
    const { id, payload } = await prepareOfflineTag(proposed, {
      profileId: session.profileId,
      baseUrl,
      displayName: session.displayName,
    });
    const issued: IssuedTag = {
      tagId: `offline:${id}`,
      label: proposed,
      payload,
      petId: null,
      petName: null,
      offlineId: id,
    };
    setIdDraft(proposed);
    setStage({ kind: "ready", issued });
  }

  async function search() {
    if (query.trim().length < 2 || searching) return;
    setSearching(true);
    setSearchNote(null);
    try {
      const result = await searchPets(query.trim(), await identity());
      if (result.kind === "results") setMatches(result.pets);
      else setSearchNote(result.message);
    } finally {
      setSearching(false);
    }
  }

  /** Choose (or clear) the animal this tag is for, before writing. */
  function choosePet(pet: DeviceTaggablePet | null) {
    if (stage.kind !== "ready") return;
    setStage({
      kind: "ready",
      issued: { ...stage.issued, petId: pet?.id ?? null, petName: pet?.name ?? null },
    });
    setMatches(null);
    setQuery("");
  }

  /**
   * Steps 1–3 in one press: save the edited Tag ID if changed, write & read
   * back over NFC, then confirm automatically.
   */
  async function writeAndConfirm(issued: IssuedTag) {
    if (writingNow.current) return;
    writingNow.current = true;
    try {
      await runWrite(issued);
    } finally {
      writingNow.current = false;
    }
  }

  async function runWrite(issued: IssuedTag) {
    setNote(null);
    let current = issued;

    // Step 1: Save edited Tag ID automatically before touching the chip.
    if (idNeedsSave(idDraft, current.label)) {
      setStage({ kind: "writing", issued: current });
      setStatusLine("Step 1 of 3 · Saving Tag ID…");
      const typed = idDraft;

      if (current.offlineId) {
        const parsed = parseTagLabel(idDraft);
        if (!parsed.ok || parsed.label === null) {
          setStage({ kind: "ready", issued: current });
          setStatusLine(null);
          setIdDraft(current.label ?? "");
          setNote({
            title: "Tag ID not saved",
            tone: "warn",
            text: idRefusedNote(
              parsed.ok ? "The tag needs an ID." : parsed.message,
              typed,
              current.label,
              buttonLabel,
            ),
          });
          return;
        }
        try {
          await setOfflineTagLabel(current.offlineId, parsed.label);
        } catch {
          setStage({ kind: "ready", issued: current });
          setStatusLine(null);
          setNote({
            title: "Tag ID not saved",
            tone: "bad",
            text: "This phone could not save the Tag ID. Nothing was written to the tag; try again.",
          });
          return;
        }
        current = { ...current, label: parsed.label };
        setIdDraft(parsed.label);
      } else {
        const renamed = await renameTagId(current.tagId, idDraft.trim(), await identity());
        if (renamed.kind !== "renamed") {
          setStage({ kind: "ready", issued: current });
          setStatusLine(null);
          setIdDraft(current.label ?? "");
          setNote({
            title: "Tag ID not saved",
            tone: "warn",
            text: idRefusedNote(renamed.message, typed, current.label, buttonLabel),
          });
          return;
        }
        current = { ...current, label: renamed.label };
        setIdDraft(renamed.label);
      }
    }

    // Step 2: Write to the chip and read it back to verify it landed.
    setStage({ kind: "writing", issued: current });
    setStatusLine(
      `Step 2 of 3 · Hold the tag steady against the top back of your phone… (${current.label ?? "new tag"})`,
    );

    if (current.offlineId) await markOfflineTagWriting(current.offlineId);

    const result = await writeTagPayload(current.payload, PROMPT, {
      lock,
      allowOverwritePayload: pendingOverwrite ?? undefined,
    });

    if (
      current.offlineId &&
      (result.kind === "occupied" || result.kind === "cancelled" || result.kind === "empty")
    ) {
      await markOfflineTagNotWritten(current.offlineId);
    }

    if (result.kind === "written") {
      setPendingOverwrite(null);
      if (current.offlineId) await markOfflineTagWritten(current.offlineId);
      await confirmAfterWrite(current, result.locked, result.lockFailed);
      return;
    }

    setStatusLine(null);
    setStage({ kind: "ready", issued: current });

    if (result.kind === "occupied") {
      await handleOccupiedTag(current, result.existingPayload);
    } else if (result.kind === "empty") {
      // Rewrite never touches an empty tag; offer the ordinary write instead.
      setPendingOverwrite(null);
      setNote({
        title: "Empty tag — not rewritten",
        tone: "warn",
        text: `This tag is empty, so nothing was rewritten. Rewrite only works on a tag that has an ID IdentiPet does not recognise. To give this empty tag ${current.label ?? "an ID"}, tap "Write to tag".`,
      });
    } else if (result.kind === "error") {
      setNote({ title: "Not written", tone: "bad", text: result.message });
    }
  }

  /**
   * Check whether an occupied tag belongs to IdentiPet. Unrecognised tags can
   * be rewritten with one more tap; IdentiPet tags are refused.
   */
  async function handleOccupiedTag(issued: IssuedTag, existingPayload: string) {
    if (issued.offlineId) {
      setNote({
        title: "Tag already holds data",
        tone: "warn",
        text: "That tag already carries data. Connect so IdentiPet can check it before rewriting, or use an empty tag.",
      });
      return;
    }

    const check = await resolveTag(existingPayload, await identity());
    if (check.kind === "resolved") {
      if (canRewriteResolution(check.resolution.result)) {
        setPendingOverwrite(existingPayload);
        setNote({
          title: "Unrecognised tag",
          tone: "info",
          text: `This tag holds data IdentiPet does not recognise. Tap "Rewrite tag" and hold the same tag again to overwrite it as ${issued.label ?? "this tag"}.`,
        });
        return;
      }
      setPendingOverwrite(null);
      setNote({
        title: "Tag left alone",
        tone: "bad",
        text: occupiedTagReason(check.resolution) ?? "This tag was left alone.",
      });
      return;
    }

    setNote({
      title: "Tag already holds data",
      tone: "warn",
      text: "That tag already carries data and could not be checked right now. Connect and try again, or use an empty tag.",
    });
  }

  /**
   * Step 3: Confirm the written & hardware-verified payload with IdentiPet
   * (or record offline confirmation) without asking for a second tap.
   */
  async function confirmAfterWrite(issued: IssuedTag, locked: boolean, lockFailed?: boolean) {
    setStage({ kind: "confirming", issued });
    setStatusLine("Step 3 of 3 · Confirming with IdentiPet…");
    setNote(null);

    if (issued.offlineId) {
      await markOfflineTagConfirmed(issued.offlineId);
      onOfflineConfirmed?.();
      setStatusLine(null);
      setStage({
        kind: "confirmed",
        message: `Saved on this phone as ${issued.label}. It will register when the phone next has a signal.`,
      });
      return;
    }

    const result = await confirmWrittenTag(
      issued.payload,
      await identity(),
      issued.petId ?? undefined,
    );

    setStatusLine(null);

    if (result.kind === "confirmed") {
      const lockNote = lockFailed
        ? " (Written and active, though permanent lock did not take.)"
        : locked
          ? " The tag is permanently locked."
          : "";
      setStage({ kind: "confirmed", message: `${result.message}${lockNote}` });
      return;
    }

    setStage({ kind: "written", issued, locked, lockFailed });
    setNote({ title: "Not confirmed yet", tone: "warn", text: result.message });
  }

  const noteBanner = note ? (
    <Banner tone={note.tone} title={note.title}>
      <Text style={{ fontSize: 13, lineHeight: 19 }}>{note.text}</Text>
    </Banner>
  ) : null;

  if (stage.kind === "confirmed") {
    return (
      <Card>
        <CardTitle>Tag ready</CardTitle>
        <Banner tone="ok" title="Written and confirmed">
          <Text style={{ fontSize: 13, lineHeight: 19 }}>{stage.message}</Text>
        </Banner>
        <Button label="Done" onPress={onDone} />
      </Card>
    );
  }

  if (stage.kind === "written" || stage.kind === "confirming") {
    const confirming = stage.kind === "confirming";
    const lockFailed = stage.kind === "written" && stage.lockFailed;

    return (
      <Card>
        <CardTitle>{confirming ? "Confirming tag…" : "Written — needs confirmation"}</CardTitle>
        {confirming ? (
          <Banner tone="info" title="Step 3 of 3">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>
              {statusLine ?? "Confirming with IdentiPet…"}
            </Text>
          </Banner>
        ) : (
          <>
            <Banner tone={lockFailed ? "warn" : "ok"} title="Written to chip">
              <Text style={{ fontSize: 13, lineHeight: 19 }}>
                {stage.issued.label ? `Tag ${stage.issued.label} is written on the chip. ` : ""}
                Confirmation with the server did not finish yet.
              </Text>
            </Banner>

            {noteBanner}

            <Button
              label="Retry confirmation"
              onPress={() => void confirmAfterWrite(stage.issued, stage.locked, stage.lockFailed)}
            />
            <Button label="Finish without confirming" variant="secondary" onPress={onDone} />
          </>
        )}
      </Card>
    );
  }

  if (stage.kind === "issuing" || stage.kind === "searching") {
    const failed = stage.kind === "searching";
    return (
      <Card>
        <CardTitle>
          {pendingOverwrite !== null ? "Rewrite this tag" : "Write an ID to this tag"}
        </CardTitle>
        {failed ? (
          <>
            {noteBanner}
            <Button label="Try again" onPress={() => void prepare()} />
            <Button label="Cancel" variant="secondary" onPress={onDone} />
          </>
        ) : (
          <Hint>Reserving the next Tag ID…</Hint>
        )}
      </Card>
    );
  }

  // stage.kind === "ready" || stage.kind === "writing"
  const writing = stage.kind === "writing";
  const rewriting = pendingOverwrite !== null;
  const issued = stage.issued;

  return (
    <Card>
      <CardTitle>{rewriting ? "Rewrite this tag" : "Write an ID to this tag"}</CardTitle>

      {issued.offlineId ? (
        <Banner tone="info" title="Offline mode">
          <Text style={{ fontSize: 13, lineHeight: 19 }}>
            Saved on this phone and registered when you reconnect. If another phone used this ID
            first, the Queue shows the new ID.
          </Text>
        </Banner>
      ) : (
        <Hint>
          {rewriting ? "This tag holds data IdentiPet does not recognise. " : "This tag is empty. "}
          Check the Tag ID, pick the animal if you know it, then tap {`"${buttonLabel}"`} and hold
          the tag steady. Saving, writing and confirming happen automatically.
        </Hint>
      )}

      <Field
        label="Tag ID"
        value={idDraft}
        onChangeText={setIdDraft}
        hint="Reserved for this tag. Change it only if the tag has a different ID printed on it."
        placeholder="e.g. CDO-000001"
        autoCapitalize="none"
      />

      {!issued.offlineId ? (
        <View style={{ marginTop: theme.space(2), gap: theme.space(2) }}>
          {issued.petName ? (
            <>
              <Text style={{ color: theme.color.text, fontSize: 15, fontWeight: "600" }}>
                For: {issued.petName}
              </Text>
              <Button
                label="Do not link to an animal"
                variant="secondary"
                onPress={() => choosePet(null)}
                disabled={writing}
              />
            </>
          ) : (
            <>
              <Field
                label="Animal (optional)"
                value={query}
                onChangeText={setQuery}
                placeholder="Pet name, breed or markings"
                autoCapitalize="none"
                hint="Leave empty to keep the tag in storage."
              />
              <Button
                label="Search pets"
                variant="secondary"
                onPress={() => void search()}
                busy={searching}
                disabled={query.trim().length < 2 || writing}
              />
              {searchNote ? <Hint>{searchNote}</Hint> : null}
              {matches?.length === 0 ? (
                <Hint>No pets match that. Register the animal first, or leave it empty.</Hint>
              ) : null}
              {matches?.map((pet) => (
                <View
                  key={pet.id}
                  style={{
                    paddingTop: theme.space(2),
                    borderTopWidth: 1,
                    borderTopColor: theme.color.border,
                    gap: theme.space(1),
                  }}
                >
                  <Text style={{ color: theme.color.text, fontSize: 15, fontWeight: "600" }}>
                    {pet.name}
                  </Text>
                  <Text style={{ color: theme.color.textMuted, fontSize: 13 }}>
                    {pet.species} · {pet.ownerName}
                  </Text>
                  {pet.hasLiveTag ? (
                    <Hint>Already has a live tag. Open its profile to replace its tag.</Hint>
                  ) : (
                    <Button
                      label={`Use for ${pet.name}`}
                      variant="secondary"
                      onPress={() => choosePet(pet)}
                      disabled={writing}
                    />
                  )}
                </View>
              ))}
            </>
          )}
        </View>
      ) : null}

      <View style={{ marginTop: theme.space(2), gap: theme.space(2) }}>
        <Chip
          label={lock ? "Will lock permanently" : "Leave rewritable"}
          active={lock}
          onPress={() => setLock((on) => !on)}
        />
        <Hint>
          {lock
            ? "Locking cannot be undone. This collar can never be reused."
            : "Recommended: keeps the tag rewritable later."}
        </Hint>
      </View>

      {writing ? (
        <Banner tone="info" title="Writing tag">
          <Text style={{ fontSize: 13, lineHeight: 19 }}>{statusLine ?? PROMPT}</Text>
        </Banner>
      ) : (
        <Button label={buttonLabel} icon="nfc" onPress={() => void writeAndConfirm(issued)} />
      )}

      {noteBanner}
    </Card>
  );
}
