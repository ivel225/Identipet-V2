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
import {
  assignControl,
  canRewriteResolution,
  idNeedsSave,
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
 * Number a blank or unrecognised tag, write it, and confirm it — on the phone.
 *
 * One button ("Write to tag" / "Rewrite tag") runs the whole sequence after
 * the tag is prepared:
 *
 *   1. Save the edited Tag ID if the staff member changed it.
 *   2. Write the code to the NFC chip and read it back from the chip.
 *   3. Confirm the verified read-back with IdentiPet (or save confirmation
 *      offline), so no second tap or extra button is needed.
 *
 * If the chip already holds different data, the app asks the register whether
 * that payload belongs to IdentiPet. Only unrecognised tags (unknown/malformed)
 * can be rewritten; active, stored, or inactive IdentiPet tags are refused.
 */

const PROMPT = "Hold the tag steady against the top back of your phone.";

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

  const [stage, setStage] = useState<Stage>({ kind: "searching" });
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<DeviceTaggablePet[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const [lock, setLock] = useState(false);
  const [idDraft, setIdDraft] = useState("");
  /** Exact unrecognised chip payload that the user may overwrite on retry. */
  const [pendingOverwrite, setPendingOverwrite] = useState<string | null>(overwritePayload);

  /* The issued code lives here and on the chip only. Leaving early loses it. */
  useUnsavedChanges(
    stage.kind === "ready" || stage.kind === "writing"
      ? "This tag's code has not been written yet. If you leave now it cannot be shown again."
      : stage.kind === "written" || stage.kind === "confirming"
        ? "The tag is written but not confirmed yet. Retry confirmation before leaving, or scan it on the Scan tab later."
        : null,
  );

  /*
    A ref, not the `busy` state, because state is the thing that has not
    updated yet. Two taps inside one frame must never mint two payloads.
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

  /** Number this tag — for one animal, or for stock with none. */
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
      } else if (result.kind === "offline" && pet === null && !pendingOverwrite) {
        await numberOffline();
      } else if (result.kind === "offline" && pendingOverwrite) {
        setStage({ kind: "searching" });
        setNote("Rewriting an unrecognised tag needs a connection. Connect and try again.");
      } else if (result.kind === "offline") {
        setStage({ kind: "searching" });
        setNote(
          "Numbering a tag for an animal needs a connection. Number it as stock instead, then choose it when registering the animal.",
        );
      } else {
        setStage({ kind: "searching" });
        setNote(result.message);
      }
    } catch {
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
   * of. It is saved before anything is written (offline-tags.ts).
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

  /**
   * Step 1–3 in one press: save edited Tag ID if changed, write & read back
   * over NFC, then confirm automatically.
   */
  async function writeAndConfirm(issued: IssuedTag) {
    setNote(null);
    let current = issued;

    // Step 1: Save edited Tag ID automatically before touching the chip.
    if (idNeedsSave(idDraft, current.label)) {
      setStage({ kind: "writing", issued: current });
      setStatusLine("Step 1 of 3 · Saving Tag ID…");

      if (current.offlineId) {
        const parsed = parseTagLabel(idDraft);
        if (!parsed.ok || parsed.label === null) {
          setStage({ kind: "ready", issued: current });
          setStatusLine(null);
          setNote(parsed.ok ? "The tag needs an ID." : parsed.message);
          return;
        }
        try {
          await setOfflineTagLabel(current.offlineId, parsed.label);
        } catch {
          setStage({ kind: "ready", issued: current });
          setStatusLine(null);
          setNote("This phone could not save the Tag ID. The tag was not written; try again.");
          return;
        }
        current = { ...current, label: parsed.label };
        setIdDraft(parsed.label);
      } else {
        const renamed = await renameTagId(current.tagId, idDraft.trim(), await identity());
        if (renamed.kind !== "renamed") {
          setStage({ kind: "ready", issued: current });
          setStatusLine(null);
          setNote(renamed.message);
          return;
        }
        current = { ...current, label: renamed.label };
        setIdDraft(renamed.label);
      }
    }

    // Step 2: Write to the chip and read it back to verify it landed.
    setStage({ kind: "writing", issued: current });
    setStatusLine(
      pendingOverwrite
        ? "Step 2 of 3 · Hold the unrecognised tag steady against the top back of your phone…"
        : "Step 2 of 3 · Hold the tag steady against the top back of your phone…",
    );

    if (current.offlineId) await markOfflineTagWriting(current.offlineId);

    const result = await writeTagPayload(current.payload, PROMPT, {
      lock,
      allowOverwritePayload: pendingOverwrite ?? undefined,
    });

    if (current.offlineId && (result.kind === "occupied" || result.kind === "cancelled")) {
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
    } else if (result.kind === "error") {
      setNote(result.message);
    }
  }

  /**
   * Check whether an occupied tag belongs to IdentiPet. Unrecognised tags can
   * be rewritten with one tap; IdentiPet tags are refused.
   */
  async function handleOccupiedTag(issued: IssuedTag, existingPayload: string) {
    if (issued.offlineId) {
      setNote(
        "That tag already carries data. Connect to check if it is unrecognised before rewriting, or use a blank tag.",
      );
      return;
    }

    const check = await resolveTag(existingPayload, await identity());
    if (check.kind === "resolved") {
      if (canRewriteResolution(check.resolution.result)) {
        setPendingOverwrite(existingPayload);
        setNote(
          `This tag is not recognised by IdentiPet. Tap "Rewrite tag" below to overwrite it as ${issued.label ?? "this tag"}.`,
        );
        return;
      }
      setPendingOverwrite(null);
      setNote(occupiedTagReason(check.resolution));
      return;
    }

    setNote(
      "That tag already carries data and could not be checked right now. Connect and try again, or use a blank tag.",
    );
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
    setNote(result.message);
  }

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

            {note ? (
              <Banner tone="warn" title="Not confirmed yet">
                <Text style={{ fontSize: 13, lineHeight: 19 }}>{note}</Text>
              </Banner>
            ) : null}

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

  if (stage.kind === "ready" || stage.kind === "writing") {
    const writing = stage.kind === "writing";
    const rewriting = pendingOverwrite !== null;

    return (
      <Card>
        <CardTitle>
          {rewriting
            ? stage.issued.petName
              ? `Rewrite tag for ${stage.issued.petName}`
              : "Rewrite this tag"
            : stage.issued.petName
              ? `Write tag for ${stage.issued.petName}`
              : "Write this tag"}
        </CardTitle>

        {stage.issued.offlineId ? (
          <Banner tone="info" title="Offline mode">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>
              Saved on this phone and registered when you reconnect. If another phone used this ID
              first, the Queue shows the new ID.
            </Text>
          </Banner>
        ) : (
          <Hint>
            1. Check or edit the Tag ID below. 2. Tap{" "}
            {rewriting ? '"Rewrite tag"' : '"Write to tag"'} and hold the tag steady until
            confirmed.
          </Hint>
        )}

        <Field
          label="Tag ID"
          value={idDraft}
          onChangeText={setIdDraft}
          hint="The ID printed on the tag. Saved automatically when you tap write."
          placeholder="e.g. CDO-000001"
          autoCapitalize="none"
        />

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
          <Button
            label={rewriting ? "Rewrite tag" : "Write to tag"}
            icon="nfc"
            onPress={() => void writeAndConfirm(stage.issued)}
          />
        )}

        {note ? (
          <Banner tone="warn" title={rewriting ? "Unrecognised tag" : "Not written"}>
            <Text style={{ fontSize: 13, lineHeight: 19 }}>{note}</Text>
          </Banner>
        ) : null}
      </Card>
    );
  }

  const isRewrite = pendingOverwrite !== null;

  return (
    <Card>
      <CardTitle>{isRewrite ? "Rewrite unrecognised tag" : "Set up this blank tag"}</CardTitle>
      <Hint>
        {isRewrite
          ? "This tag is not registered in IdentiPet. Choose stock or an animal, check the Tag ID, then tap Rewrite tag — saving, writing, and confirmation happen automatically."
          : "Choose stock or an animal, check the Tag ID, then tap Write to tag — saving, writing, and confirmation happen automatically."}
      </Hint>

      <Button
        label={isRewrite ? "Rewrite as stock tag" : "Number as stock"}
        onPress={() => void issue(null)}
        {...assignControl(stage.kind === "issuing" ? stage.petId : null, STOCK_ROW)}
      />

      <Field
        label="Or link directly to a pet"
        value={query}
        onChangeText={setQuery}
        placeholder="Pet name, breed or markings"
        autoCapitalize="none"
      />

      <Button
        label="Search pets"
        variant="secondary"
        onPress={() => void search()}
        busy={busy && stage.kind === "searching"}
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

          {pet.hasLiveTag ? (
            <Hint>Already has a live tag. Open its profile to replace its tag.</Hint>
          ) : (
            <Button
              label={isRewrite ? `Rewrite tag for ${pet.name}` : `Prepare tag for ${pet.name}`}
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
