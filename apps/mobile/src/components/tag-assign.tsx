import { useRef, useState } from "react";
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
import { assignControl, STOCK_ROW, type IssuedTag, type Stage } from "../tag-assign-stage";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint } from "./ui";
import { confirmWrittenTag, issueStockTag, renameTagId, searchPets } from "../api";
import { readTagPayload, writeTagPayload } from "../nfc";
import { useSession } from "../use-session";
import { useTheme } from "../use-theme";
import { useUnsavedChanges } from "../unsaved";

/**
 * Number a blank tag, write it, and confirm it — on the phone.
 *
 * This is the console's blank-tag flow, which the app could not do. It could
 * only issue a code already bound to an animal, so a bag of blank collars
 * could not be numbered, the printed ID could not be set at all, and nothing
 * could be confirmed: a tag written here stayed `issued` for ever, because
 * `active` means a chip was READ carrying the code.
 *
 * The order matters and is the console's:
 *
 *   1. Number the tag — for a chosen animal, or for stock with no animal yet.
 *   2. Correct the printed ID if the plastic says something else. The chip is
 *      untouched by that: the ID was never written to it.
 *   3. Write the code to the chip.
 *   4. Tap the tag again. The read-back is what makes it active, and only then
 *      is the chosen animal linked — so a choice made for one tag can never
 *      land on another one scanned by mistake.
 *
 * ## Locking is offered, not assumed
 *
 * NTAG215 lock bits are one-way in silicon. A locked collar can never be
 * rewritten, so a tag recovered from a deregistered animal becomes scrap. For
 * tags bought in bulk that may be the wrong trade, so it is a choice, OFF by
 * default, with the consequence stated beside it.
 */

const PROMPT = "Hold the blank tag against the top of your phone.";
const CONFIRM_PROMPT = "Hold the tag against the phone again to confirm it.";

export function TagAssign({
  baseUrl,
  role,
  onDone,
}: {
  baseUrl: string;
  role: UserRole;
  onDone: () => void;
}) {
  const theme = useTheme();
  const { token, session } = useSession();

  const [stage, setStage] = useState<Stage>({ kind: "searching" });
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<DeviceTaggablePet[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [lock, setLock] = useState(false);
  const [idDraft, setIdDraft] = useState("");

  /* The issued code lives here and on the chip only. Leaving early loses it. */
  useUnsavedChanges(
    stage.kind === "ready" || stage.kind === "writing"
      ? "This tag's code has not been written yet. If you leave now it cannot be shown again."
      : stage.kind === "written" || stage.kind === "confirming"
        ? "The tag is written but not confirmed, so it does not resolve yet. Confirm it before leaving, or scan it on the Scan tab later."
        : null,
  );
  const [savingId, setSavingId] = useState(false);

  /*
    A ref, not the `busy` state, because state is the thing that has not
    updated yet.

    `disabled` on a Pressable only takes effect on the next render, so two taps
    inside one frame both fire and both mint a payload. That window is small
    and the loss inside it is permanent, which is the combination a ref is for.
  */
  const issuing = useRef(false);

  async function identity() {
    return { baseUrl, role, accessToken: await token(baseUrl) };
  }

  async function search() {
    if (query.trim().length < 2 || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await searchPets(query.trim(), await identity());
      if (result.kind === "results") setMatches(result.pets);
      else setNote(result.message);
    } finally {
      setBusy(false);
    }
  }

  /** Number this blank tag — for one animal, or for stock with none. */
  async function issue(pet: DeviceTaggablePet | null) {
    if (issuing.current) return;
    issuing.current = true;

    setBusy(true);
    setNote(null);
    setStage({ kind: "issuing", petId: pet?.id ?? STOCK_ROW });
    try {
      const result = await issueStockTag(await identity());
      if (result.kind === "issued") {
        const issued: IssuedTag = {
          tagId: result.issued.tagId,
          label: result.issued.label,
          payload: result.issued.payload,
          petId: pet?.id ?? null,
          petName: pet?.name ?? null,
        };
        setIdDraft(issued.label ?? "");
        setStage({ kind: "ready", issued });
      } else if (result.kind === "offline" && pet === null) {
        await numberOffline();
      } else if (result.kind === "offline") {
        setStage({ kind: "searching" });
        setNote(
          "Numbering a tag for an animal needs a connection. Number it as stock instead, then choose it when registering the animal.",
        );
      } else {
        // Back to the results, so the buttons come back and another pet can be
        // tried. Staying in `issuing` would leave every row refused with
        // nothing in flight.
        setStage({ kind: "searching" });
        setNote(result.message);
      }
    } catch {
      /*
        The numbering could not be saved on this phone (storage or Keystore
        refused). Nothing was written to the chip — the write only starts from
        `ready` — so say so and give the buttons back for another try, rather
        than leaving every row disabled under a stage with nothing in flight.
      */
      setStage({ kind: "searching" });
      setNote(
        "This phone could not save the tag's numbering, so nothing was written to the tag. Try again.",
      );
    } finally {
      issuing.current = false;
      setBusy(false);
    }
  }

  /**
   * No signal: make the chip code here and propose the next ID this phone knows
   * of. It is saved before anything is written (offline-tags.ts), and
   * registered when the phone next syncs — keeping this ID unless another
   * phone synced it first, in which case it is given the next free one.
   */
  async function numberOffline() {
    const known = [
      ...((await savedStock(baseUrl))?.rows.map((tag) => tag.label) ?? []),
      ...(await offlineTags()).map(currentLabel),
    ];
    if (!session) {
      setStage({ kind: "searching" });
      setNote("Sign in again to number tags.");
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

  /** Correct the ID printed on the plastic. The chip is not rewritten. */
  async function saveId(issued: IssuedTag) {
    if (savingId || idDraft.trim() === "" || idDraft.trim() === (issued.label ?? "")) return;
    setNote(null);

    // Numbered offline: the ID is a proposal kept on the phone until it syncs.
    if (issued.offlineId) {
      const parsed = parseTagLabel(idDraft);
      if (!parsed.ok || parsed.label === null) {
        setNote(parsed.ok ? "The tag needs an ID." : parsed.message);
        return;
      }
      try {
        await setOfflineTagLabel(issued.offlineId, parsed.label);
      } catch {
        setNote(
          "This phone could not save the corrected ID. The tag keeps its earlier ID; try again.",
        );
        return;
      }
      setStage({ kind: "ready", issued: { ...issued, label: parsed.label } });
      setIdDraft(parsed.label);
      return;
    }

    setSavingId(true);
    try {
      const result = await renameTagId(issued.tagId, idDraft.trim(), await identity());
      if (result.kind === "renamed") {
        setStage({ kind: "ready", issued: { ...issued, label: result.label } });
        setIdDraft(result.label);
      } else {
        setNote(result.message);
      }
    } finally {
      setSavingId(false);
    }
  }

  async function write(issued: IssuedTag) {
    setStage({ kind: "writing", issued });
    setNote(null);

    // Recorded before the chip is touched: a crash mid-write must not read later
    // as "nothing was written" while a collar carries this code.
    if (issued.offlineId) await markOfflineTagWriting(issued.offlineId);

    const result = await writeTagPayload(issued.payload, PROMPT, { lock });

    /*
      Back to "not written" only when nothing can have reached a chip: the tag
      already held data and was left alone, or the person cancelled. An error
      can come AFTER the write (the read-back check fails, the tag is pulled
      away), so it keeps "writing", which syncs as unconfirmed rather than
      leaving a collar carrying a code nobody will ever register.
    */
    if (issued.offlineId && (result.kind === "occupied" || result.kind === "cancelled")) {
      await markOfflineTagNotWritten(issued.offlineId);
    }

    if (result.kind === "written") {
      if (issued.offlineId) await markOfflineTagWritten(issued.offlineId);
      setStage({ kind: "written", issued, locked: result.locked, lockFailed: result.lockFailed });
      return;
    }

    /*
      Back to `ready`, never back to the search.

      The payload has been issued and exists nowhere else — losing this screen
      would leave a numbered tag with nothing written to any collar, which can
      only be recovered by deactivating it and starting again.
    */
    setStage({ kind: "ready", issued });

    if (result.kind === "occupied") {
      setNote("That tag already carries data, so it was left alone. Use a blank tag.");
    } else if (result.kind === "error") {
      setNote(result.message);
    }
    // A cancellation says nothing: the person who cancelled knows.
  }

  /** Read the chip back. This is the step that makes the tag active. */
  async function confirm(issued: IssuedTag) {
    setStage({ kind: "confirming", issued });
    setNote(null);

    const read = await readTagPayload(CONFIRM_PROMPT);

    if (read.kind !== "read") {
      setStage({ kind: "written", issued, locked: lock });
      if (read.kind === "empty") setNote("That tag is blank. Write it before confirming.");
      else if (read.kind === "error") setNote(read.message);
      return;
    }

    /*
      The tag under the phone must be the one just written. Confirming whatever
      is read would mark a different collar active — and, with an animal
      chosen, link that animal to somebody else's tag.
    */
    if (read.payload !== issued.payload) {
      setStage({ kind: "written", issued, locked: lock });
      setNote("That is a different tag. Hold the one just written against the phone.");
      return;
    }

    // Numbered offline: the read-back is recorded here and sent when it syncs.
    if (issued.offlineId) {
      await markOfflineTagConfirmed(issued.offlineId);
      setStage({
        kind: "confirmed",
        message: `Saved on this phone as ${issued.label}. It is registered when the phone next has a signal. If another phone registered ${issued.label} first, this tag gets the next free number, and the Queue tells you what to write on it.`,
      });
      return;
    }

    const result = await confirmWrittenTag(
      read.payload,
      await identity(),
      issued.petId ?? undefined,
    );

    if (result.kind === "confirmed") {
      setStage({ kind: "confirmed", message: result.message });
      return;
    }

    setStage({ kind: "written", issued, locked: lock });
    setNote(result.message);
  }

  if (stage.kind === "confirmed") {
    return (
      <Card>
        <CardTitle>Tag confirmed</CardTitle>
        <Banner tone="ok" title="Confirmed">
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
        <CardTitle>Written to the tag</CardTitle>
        <Banner
          tone={lockFailed ? "warn" : "ok"}
          title={
            lockFailed
              ? "Written, but not locked"
              : stage.kind === "written" && stage.locked
                ? "Written and locked"
                : "Written"
          }
        >
          <Text style={{ fontSize: 13, lineHeight: 19 }}>
            {stage.issued.label ? `Tag ${stage.issued.label}. ` : ""}
            {stage.issued.petName
              ? `It is linked to ${stage.issued.petName} once confirmed.`
              : "It belongs to no animal yet."}
            {lockFailed
              ? " The code is on the tag and was read back, but the lock did not take. The tag works and can still be rewritten."
              : ""}
          </Text>
        </Banner>

        <Hint>
          Tap the tag once more. Until that read succeeds it stays issued, not active — an
          unconfirmed tag may never have reached hardware.
        </Hint>

        {confirming ? (
          <Banner tone="info" title="Waiting for the tag">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>{CONFIRM_PROMPT}</Text>
          </Banner>
        ) : (
          <Button
            label="Tap the tag to confirm"
            icon="nfc"
            onPress={() => void confirm(stage.issued)}
          />
        )}

        {note ? (
          <Banner tone="warn" title="Not confirmed">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>{note}</Text>
          </Banner>
        ) : null}

        <Button label="Finish without confirming" variant="secondary" onPress={onDone} />
      </Card>
    );
  }

  if (stage.kind === "ready" || stage.kind === "writing") {
    const writing = stage.kind === "writing";

    return (
      <Card>
        <CardTitle>
          {stage.issued.petName ? `Write the tag for ${stage.issued.petName}` : "Write this tag"}
        </CardTitle>
        {stage.issued.offlineId ? (
          <Banner tone="info" title="No connection: numbered on this phone">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>
              The ID is registered when the phone next has a signal. If another phone registered the
              same ID first, this tag is given the next free number, and the Queue tells you what to
              write on it.
            </Text>
          </Banner>
        ) : (
          <Hint>
            This code is shown once and is stored only as a hash, so it cannot be recovered. If it
            is lost before it reaches a tag, deactivate the tag and issue another.
          </Hint>
        )}

        <Field
          label="Tag ID"
          value={idDraft}
          onChangeText={setIdDraft}
          hint="The ID printed on the plastic. Change it to match, then save."
          placeholder="e.g. CDO-000001"
          autoCapitalize="none"
        />
        <Button
          label="Save ID"
          variant="secondary"
          onPress={() => void saveId(stage.issued)}
          busy={savingId}
          disabled={
            writing || idDraft.trim() === "" || idDraft.trim() === (stage.issued.label ?? "")
          }
        />

        <Text
          accessibilityLabel="Tag payload to write"
          selectable
          style={{
            marginTop: theme.space(2),
            padding: theme.space(3),
            borderRadius: 10,
            backgroundColor: theme.color.surfaceSunken,
            color: theme.color.text,
            fontFamily: "monospace",
            fontSize: 12,
          }}
        >
          {stage.issued.payload}
        </Text>

        <View style={{ marginTop: theme.space(3), gap: theme.space(2) }}>
          <Chip
            label={lock ? "Will lock permanently" : "Leave rewritable"}
            active={lock}
            onPress={() => setLock((on) => !on)}
          />
          <Hint>
            {lock
              ? "Locking cannot be undone. This collar can never be reused for another animal."
              : "The tag can be rewritten later. A rewritten tag stops resolving and reports as unknown, rather than resolving to the wrong animal."}
          </Hint>
        </View>

        {writing ? (
          <Banner tone="info" title="Waiting for the tag">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>{PROMPT}</Text>
          </Banner>
        ) : (
          <Button label="Write to tag" icon="nfc" onPress={() => void write(stage.issued)} />
        )}

        {note ? (
          <Banner tone="warn" title="Not written">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>{note}</Text>
          </Banner>
        ) : null}
      </Card>
    );
  }

  return (
    <Card>
      <CardTitle>Write this blank tag</CardTitle>
      <Hint>
        Number it for stock now and link it to an animal later, or find the animal it is for and
        link it as the tag is written.
      </Hint>

      <Button
        label="Number as stock"
        onPress={() => void issue(null)}
        {...assignControl(stage.kind === "issuing" ? stage.petId : null, STOCK_ROW)}
      />

      <Field
        label="Search pets"
        value={query}
        onChangeText={setQuery}
        placeholder="Pet name, breed or markings"
        autoCapitalize="none"
      />

      <Button
        label="Search"
        onPress={() => void search()}
        busy={busy && stage.kind === "searching"}
        /*
          Refused while a code is being issued, because `search` refuses itself
          in that state anyway — and a control that looks pressable and does
          nothing reads as the app having frozen.
        */
        disabled={query.trim().length < 2 || stage.kind === "issuing"}
      />

      {note ? (
        <Banner tone="warn" title="Could not continue">
          <Text style={{ fontSize: 13, lineHeight: 19 }}>{note}</Text>
        </Banner>
      ) : null}

      {matches?.length === 0 ? (
        <Hint>No pets match that. Register the animal first, then come back to its tag.</Hint>
      ) : null}

      {matches?.map((pet) => (
        <View
          key={pet.id}
          style={{
            marginTop: theme.space(3),
            paddingTop: theme.space(3),
            borderTopWidth: 1,
            borderTopColor: theme.color.border,
            gap: theme.space(2),
          }}
        >
          <Text style={{ color: theme.color.text, fontSize: 15, fontWeight: "600" }}>
            {pet.name}
          </Text>
          <Text style={{ color: theme.color.textMuted, fontSize: 13 }}>
            {pet.species} · {pet.ownerName}
          </Text>

          {/*
            A pet may hold only one live tag, enforced by a partial unique
            index. Said here rather than discovered when the button fails, so
            the answer arrives before a tag is against the phone.
          */}
          {pet.hasLiveTag ? (
            <Hint>Already has a live tag. Replace it from the web app first.</Hint>
          ) : (
            <Button
              label={`Prepare tag for ${pet.name}`}
              variant="secondary"
              onPress={() => void issue(pet)}
              {...assignControl(stage.kind === "issuing" ? stage.petId : null, pet.id)}
            />
          )}
        </View>
      ))}
    </Card>
  );
}
