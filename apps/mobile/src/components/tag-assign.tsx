import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import { parseTagLabel, type DeviceTaggablePet, type UserRole } from "@identipet/domain";
import {
  currentLabel,
  discardOfflineTag,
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
import {
  actOnTag,
  confirmWrittenTag,
  issueStockTag,
  renameTagId,
  resolveTag,
  searchPets,
} from "../api";
import { writeTagPayload } from "../nfc";
import { viewerCan } from "../auth";
import { useSession } from "../use-session";
import { useTheme } from "../use-theme";
import { useUnsavedChanges } from "../unsaved";

/**
 * Write an ID to a blank tag, or rewrite an unrecognised one — on the phone.
 *
 * Opening this card reserves NOTHING in the register. A Tag ID and chip code
 * are minted only when the person actually presses "Write to tag" / "Rewrite
 * tag" — and if they cancel or leave before anything is written to the chip,
 * any reserved ID is released automatically so unused numbers do not pile up
 * in Tag storage.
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
  const canRegister = viewerCan(session, role, "register_records");

  const [stage, setStage] = useState<Stage>({ kind: "searching" });
  const [chosenPet, setChosenPet] = useState<{ id: string; name: string } | null>(null);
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

  const issuing = useRef(false);
  const writingNow = useRef(false);
  /** Tracks a reserved tag that has NOT been written to any chip yet, so leaving releases it. */
  const unwrittenRef = useRef<IssuedTag | null>(null);
  /** IDs whose write ended in an error: possibly on a chip, so never released. */
  const mayBeOnChip = useRef(new Set<string>());
  /** The chip write is in flight: its result is not known, so nothing is released. */
  const chipWriteInFlight = useRef(false);

  async function identity() {
    return { baseUrl, role, accessToken: await token(baseUrl) };
  }

  async function releaseUnwritten(tag: IssuedTag | null) {
    if (!tag || mayBeOnChip.current.has(tag.tagId) || chipWriteInFlight.current) return;
    if (tag.offlineId) {
      await discardOfflineTag(tag.offlineId).catch(() => undefined);
      return;
    }
    const reason = { reason: "Released unused tag reservation before writing" };
    try {
      const who = await identity();
      // Gives the number back. A server without this action refuses it with
      // 400; `remove` then takes the reservation out of storage, number kept.
      const released = await actOnTag(tag.tagId, "release_unwritten", reason, who);
      if (released.kind === "refused" && released.status === 400) {
        await actOnTag(tag.tagId, "remove", reason, who);
      }
    } catch {
      // Best-effort release if connection dropped while leaving.
    }
  }

  useEffect(() => {
    return () => {
      const pending = unwrittenRef.current;
      unwrittenRef.current = null;
      if (pending) void releaseUnwritten(pending);
    };
    // Release any unwritten reservation when the card unmounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const buttonLabel = pendingOverwrite !== null ? "Rewrite tag" : "Write to tag";

  /** Reserve a Tag ID only when "Write to tag" is pressed. */
  async function reserveTag(): Promise<IssuedTag | null> {
    if (issuing.current) return null;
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
          petId: chosenPet?.id ?? null,
          petName: chosenPet?.name ?? null,
        };
        unwrittenRef.current = issued;
        if (!idDraft.trim()) setIdDraft(issued.label ?? "");
        setStage({ kind: "ready", issued });
        return issued;
      }
      if (result.kind === "offline" && !pendingOverwrite) {
        return await numberOffline();
      }
      if (result.kind === "offline") {
        setStage({ kind: "searching" });
        setNote({
          title: "No connection",
          tone: "warn",
          text: "Rewriting a tag that already holds data needs a connection, so IdentiPet can check it first. Connect and tap Try again.",
        });
        return null;
      }
      setStage({ kind: "searching" });
      setNote({ title: "Could not prepare a Tag ID", tone: "bad", text: result.message });
      return null;
    } catch {
      setStage({ kind: "searching" });
      setNote({
        title: "Could not prepare a Tag ID",
        tone: "bad",
        text: "This phone could not reserve a Tag ID, so nothing was written to the tag. Tap Try again.",
      });
      return null;
    } finally {
      issuing.current = false;
    }
  }

  async function numberOffline(): Promise<IssuedTag | null> {
    const known = [
      ...((await savedStock(baseUrl))?.rows.map((tag) => tag.label) ?? []),
      ...(await offlineTags()).map(currentLabel),
    ];
    if (!session) {
      setStage({ kind: "searching" });
      setNote({ title: "Signed out", tone: "warn", text: "Sign in again to write tags." });
      return null;
    }
    const typed = idDraft.trim();
    let proposed = nextProposedLabel(known);
    if (typed !== "") {
      const parsed = parseTagLabel(typed);
      if (parsed.ok && parsed.label) proposed = parsed.label;
    }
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
    unwrittenRef.current = issued;
    setIdDraft(proposed);
    setStage({ kind: "ready", issued });
    return issued;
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

  function choosePet(pet: DeviceTaggablePet | null) {
    const next = pet ? { id: pet.id, name: pet.name } : null;
    setChosenPet(next);
    if (stage.kind === "ready") {
      const updated = { ...stage.issued, petId: next?.id ?? null, petName: next?.name ?? null };
      unwrittenRef.current = updated;
      setStage({ kind: "ready", issued: updated });
    }
    setMatches(null);
    setQuery("");
  }

  async function writeAndConfirm(existingIssued?: IssuedTag) {
    if (writingNow.current || issuing.current) return;
    writingNow.current = true;
    try {
      if (idDraft.trim() !== "") {
        const parsed = parseTagLabel(idDraft);
        if (!parsed.ok || parsed.label === null) {
          const kept = existingIssued?.label ?? null;
          if (kept) setIdDraft(kept);
          setNote({
            title: "Tag ID not saved",
            tone: "warn",
            text: idRefusedNote(
              parsed.ok ? "The tag needs an ID." : parsed.message,
              idDraft,
              kept,
              buttonLabel,
            ),
          });
          return;
        }
      }

      const issued = existingIssued ?? (await reserveTag());
      if (!issued) return;
      await runWrite(issued);
    } finally {
      writingNow.current = false;
    }
  }

  async function cancelBeforeWrite() {
    const pending = unwrittenRef.current;
    unwrittenRef.current = null;
    if (pending) await releaseUnwritten(pending);
    onDone();
  }

  async function runWrite(issued: IssuedTag) {
    setNote(null);
    let current: IssuedTag = {
      ...issued,
      petId: chosenPet?.id ?? issued.petId,
      petName: chosenPet?.name ?? issued.petName,
    };
    unwrittenRef.current = current;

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
        unwrittenRef.current = current;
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
        unwrittenRef.current = current;
        setIdDraft(renamed.label);
      }
    }

    setStage({ kind: "writing", issued: current });
    setStatusLine(
      `Step 2 of 3 · Hold the tag steady against the top back of your phone… (${current.label ?? "new tag"})`,
    );

    if (current.offlineId) await markOfflineTagWriting(current.offlineId);

    chipWriteInFlight.current = true;
    let result: Awaited<ReturnType<typeof writeTagPayload>>;
    try {
      result = await writeTagPayload(current.payload, PROMPT, {
        lock,
        allowOverwritePayload: pendingOverwrite ?? undefined,
      });
    } finally {
      chipWriteInFlight.current = false;
    }

    if (
      current.offlineId &&
      (result.kind === "occupied" ||
        result.kind === "cancelled" ||
        result.kind === "empty" ||
        (result.kind === "error" && !result.writeStarted))
    ) {
      await markOfflineTagNotWritten(current.offlineId);
    }

    if (result.kind === "written") {
      unwrittenRef.current = null;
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
      setPendingOverwrite(null);
      setNote({
        title: "Empty tag — not rewritten",
        tone: "warn",
        text: `This tag is empty, so nothing was rewritten. Rewrite only works on a tag that has an ID IdentiPet does not recognise. To give this empty tag ${current.label ?? "an ID"}, tap "Write to tag".`,
      });
    } else if (result.kind === "error") {
      /*
        Once the write went out to the chip, an error can still mean the chip
        took the code (the tag moved away during the read-back), so this ID may
        be on a collar now. Never release it on leaving: an unused reservation
        is cleared from Tag storage, a released ID on a real chip is not.
        An error before anything was sent leaves the ID unused, and leaving
        gives it back as usual.
      */
      if (result.writeStarted) mayBeOnChip.current.add(current.tagId);
      setNote({ title: "Not written", tone: "bad", text: result.message });
    }
  }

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
        <CardTitle>Tag confirmed</CardTitle>
        <Banner tone="ok" title="Ready for use">
          <Text style={{ fontSize: 13, lineHeight: 19 }}>{stage.message}</Text>
        </Banner>
        <Button label="Done" onPress={onDone} />
      </Card>
    );
  }

  if (stage.kind === "written" || stage.kind === "confirming") {
    const confirming = stage.kind === "confirming";
    return (
      <Card>
        <CardTitle>Confirming tag</CardTitle>
        {confirming ? (
          <Banner tone="info" title="Confirming">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>
              {statusLine ?? "Confirming with IdentiPet…"}
            </Text>
          </Banner>
        ) : (
          <>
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

  const issuingNow = stage.kind === "issuing";
  const writing = stage.kind === "writing";
  const busy = issuingNow || writing;
  const rewriting = pendingOverwrite !== null;
  const issued = stage.kind === "ready" || stage.kind === "writing" ? stage.issued : null;
  const activePetName = chosenPet?.name ?? issued?.petName ?? null;

  return (
    <Card>
      <CardTitle>{rewriting ? "Rewrite this tag" : "Write an ID to this tag"}</CardTitle>

      {issued?.offlineId ? (
        <Banner tone="info" title="Offline mode">
          <Text style={{ fontSize: 13, lineHeight: 19 }}>
            Saved on this phone and registered when you reconnect. If another phone used this ID
            first, the Queue shows the new ID.
          </Text>
        </Banner>
      ) : (
        <Hint>
          {rewriting ? "This tag holds data IdentiPet does not recognise. " : "This tag is empty. "}
          Pick the animal if you know it, optionally enter a printed Tag ID, then tap{" "}
          {`"${buttonLabel}"`} and hold the tag steady. A Tag ID is reserved only when you tap{" "}
          {`"${buttonLabel}"`}.
        </Hint>
      )}

      <Field
        label="Tag ID"
        value={idDraft}
        onChangeText={setIdDraft}
        hint={
          issued
            ? "Reserved for this tag. Change it only if the tag has a different ID printed on it."
            : "Leave blank to use the next CDO number automatically, or type the ID printed on the tag."
        }
        placeholder="e.g. CDO-000001"
        autoCapitalize="none"
      />

      {!issued?.offlineId ? (
        <View style={{ marginTop: theme.space(2), gap: theme.space(2) }}>
          {activePetName ? (
            <>
              <Text style={{ color: theme.color.text, fontSize: 15, fontWeight: "600" }}>
                For: {activePetName}
              </Text>
              <Button
                label="Do not link to an animal"
                variant="secondary"
                onPress={() => choosePet(null)}
                disabled={busy}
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
                disabled={query.trim().length < 2 || busy}
              />
              {searchNote ? <Hint>{searchNote}</Hint> : null}
              {matches?.length === 0 ? (
                <Hint>
                  {canRegister
                    ? "No pets match that. Register the animal first, or leave it empty."
                    : "No pets match that. Ask Veterinary Staff to register the animal first, or leave it empty."}
                </Hint>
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
                      disabled={busy}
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

      {busy ? (
        <Banner tone="info" title={issuingNow ? "Reserving Tag ID" : "Writing tag"}>
          <Text style={{ fontSize: 13, lineHeight: 19 }}>
            {issuingNow ? "Reserving the next Tag ID…" : (statusLine ?? PROMPT)}
          </Text>
        </Banner>
      ) : (
        <>
          <Button
            label={buttonLabel}
            icon="nfc"
            onPress={() => void writeAndConfirm(issued ?? undefined)}
          />
          <Button label="Cancel" variant="secondary" onPress={() => void cancelBeforeWrite()} />
        </>
      )}

      {noteBanner}
    </Card>
  );
}
