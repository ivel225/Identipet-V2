import { useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import type { DeviceTagSummary } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint, useStyles } from "./ui";
import { writeTagPayload } from "../nfc";
import {
  actOnTag,
  renameTagId,
  resolveTag,
  type RequestIdentity,
  type StockTagIssued,
} from "../api";
import {
  canRewriteResolution,
  idNeedsSave,
  idRefusedNote,
  occupiedTagReason,
} from "../tag-assign-stage";
import { useUnsavedChanges } from "../unsaved";

/**
 * The console's tag maintenance, on an animal's record.
 *
 * Three things can happen to a collar that is on an animal, and the field is
 * where they are noticed: it broke and needs a new one, it broke and the
 * office already has a written spare in a drawer, or the animal should not
 * have a live collar at all. Each needs a reason of at least ten characters,
 * because a collar that stops answering scans is the event somebody comes
 * looking for.
 *
 * Replacing mints a code and hands it back ONCE. So the sequence after that is
 * the same one a fresh tag uses — write, then read back to confirm — and until
 * the read-back the new tag is `issued` rather than active. A collar that was
 * never actually written must not be able to pass for a live one.
 */

const WRITE_PROMPT = "Hold the tag steady against the top back of your phone.";
const QUICK_REASONS = ["Lost collar tag", "Damaged collar tag", "Tag was overwritten"] as const;

type Mode = "replace" | "storage" | "deactivate";

const TITLES: Record<Mode, string> = {
  replace: "Replace with a new tag",
  storage: "Replace from storage",
  deactivate: "Deactivate this tag",
};

const EXPLANATIONS: Record<Mode, string> = {
  replace:
    "A new code is issued for this animal and this tag is retired. You then write the code to the new collar and confirm it here.",
  storage:
    "A tag the office already numbered and wrote takes this one's place. Type the ID printed on it. Nothing needs writing.",
  deactivate:
    "The collar is retired with no replacement. Scanning it will say the tag is inactive rather than unknown.",
};

export function TagActions({
  tag,
  identity,
  onChanged,
  onReplacementIssued,
}: {
  tag: DeviceTagSummary;
  identity: () => Promise<RequestIdentity>;
  /** Called once the record has changed, so the screen can reload it. */
  onChanged: () => void;
  /**
   * A replacement code was minted. The RECORD holds it from here, not this card.
   *
   * This card belongs to the old tag, and replacing retires that tag — so the
   * reload that follows drops it from the live list and unmounts this card. The
   * code lived in this card's state, and is shown exactly once: it vanished
   * with the card before it could be written, leaving a retired collar and a
   * replacement nobody could ever write.
   */
  onReplacementIssued: (issued: StockTagIssued) => void;
}) {
  const styles = useStyles();
  const [mode, setMode] = useState<Mode | null>(null);
  const [reason, setReason] = useState("");
  const [storageId, setStorageId] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  function reset() {
    setMode(null);
    setReason("");
    setStorageId("");
    setProblem(null);
  }

  async function run(action: Mode) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setNote(null);
    try {
      const result = await actOnTag(
        tag.id,
        action === "storage" ? "replace_from_storage" : action,
        action === "storage" ? { reason, storageId } : { reason },
        await identity(),
      );

      if (result.kind !== "done") {
        setProblem(result.message);
        return;
      }

      if (result.issued) {
        /*
          The old tag is already retired at this point, whether or not the new
          one is ever written. That is the safe order — an animal with no live
          collar is a gap somebody can see, while two live collars is a
          register that contradicts itself.
        */
        onReplacementIssued(result.issued);
        reset();
        onChanged();
        return;
      }

      setNote(result.message);
      reset();
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  if (mode) {
    const ready = reason.trim().length >= 10 && (mode !== "storage" || storageId.trim() !== "");

    return (
      <Card>
        <CardTitle>{TITLES[mode]}</CardTitle>
        <Hint>{EXPLANATIONS[mode]}</Hint>

        {problem ? (
          <Banner tone="bad" title="Not done">
            <Text style={styles.bodyText}>{problem}</Text>
          </Banner>
        ) : null}

        {mode === "storage" ? (
          <Field
            label="Replacement tag ID"
            value={storageId}
            onChangeText={setStorageId}
            placeholder="e.g. CDO-000002"
            autoCapitalize="none"
            hint="The number printed on the tag from storage."
          />
        ) : null}

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
          {QUICK_REASONS.map((preset) => (
            <Chip
              key={preset}
              label={preset}
              active={reason === preset}
              onPress={() => setReason(preset)}
            />
          ))}
        </View>

        <Field
          label="Reason"
          value={reason}
          onChangeText={setReason}
          multiline
          hint="Pick a preset above or type at least 10 characters."
        />

        <Button label={TITLES[mode]} onPress={() => void run(mode)} busy={busy} disabled={!ready} />
        <Button label="Cancel" variant="secondary" onPress={reset} disabled={busy} />
      </Card>
    );
  }

  return (
    <Card>
      <CardTitle>Tag {tag.label}</CardTitle>
      <Hint>
        {tag.status === "issued"
          ? "Written but not yet confirmed, so it does not resolve. Scan it on the Scan tab to confirm it."
          : `This collar is ${tag.status}.`}
      </Hint>

      {note ? (
        <Banner tone="ok" title="Done">
          <Text style={styles.bodyText}>{note}</Text>
        </Banner>
      ) : null}

      <Button
        label="Replace with a new tag"
        variant="secondary"
        onPress={() => {
          setNote(null);
          setMode("replace");
        }}
      />
      <Button
        label="Replace from storage"
        variant="secondary"
        onPress={() => {
          setNote(null);
          setMode("storage");
        }}
      />
      <Button
        label="Deactivate this tag"
        variant="secondary"
        onPress={() => {
          setNote(null);
          setMode("deactivate");
        }}
      />
    </Card>
  );
}

/**
 * Write a replacement code to a new collar, then read it back to confirm it.
 *
 * Held by the RECORD, keyed by the new tag, so a reload of the record — which
 * now happens whenever a sync lands or somebody pulls to refresh — cannot take
 * the write-once code with it. Until the read-back, the new tag is `issued`
 * rather than active: a collar that was never actually written must not be
 * able to pass for a live one.
 */
export function ReplacementWriter({
  issued,
  identity,
  onConfirmed,
}: {
  issued: StockTagIssued;
  identity: () => Promise<RequestIdentity>;
  onConfirmed: (message: string) => void;
}) {
  const styles = useStyles();
  const [lock, setLock] = useState(false);
  const [label, setLabel] = useState(issued.label ?? "");
  const [savedLabel, setSavedLabel] = useState(issued.label);
  const [busy, setBusy] = useState(false);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [problemTitle, setProblemTitle] = useState("Not done");
  const [pendingOverwrite, setPendingOverwrite] = useState<string | null>(null);
  const [written, setWritten] = useState<{ locked: boolean; lockFailed?: boolean } | null>(null);

  /*
    Leaving now loses something nobody can recover: the code exists in this
    component's state and on the chip, if it got that far, and nowhere else.
  */
  useUnsavedChanges(
    written
      ? "The new tag is written but not confirmed yet. Retry confirmation before leaving, or scan it on the Scan tab later."
      : "The replacement code has not been written to a tag. If you leave now it cannot be shown again, and the new tag will have to be replaced.",
  );

  async function confirmWithServer(locked: boolean, lockFailed?: boolean) {
    setStatusLine("Step 3 of 3 · Confirming with IdentiPet…");
    const result = await actOnTag(
      issued.tagId,
      "verify",
      { payload: issued.payload },
      await identity(),
    );

    setStatusLine(null);
    if (result.kind === "done") {
      const lockNote = lockFailed
        ? " (Written and active, though permanent lock did not take.)"
        : locked
          ? " The tag is permanently locked."
          : "";
      onConfirmed(`${result.message}${lockNote}`);
      return;
    }

    setWritten({ locked, lockFailed });
    setProblem(result.message);
  }

  async function writeAndConfirm() {
    if (busy) return;
    setBusy(true);
    setProblem(null);

    try {
      // Step 1: Save edited Tag ID automatically before touching the chip.
      if (idNeedsSave(label, savedLabel)) {
        setStatusLine("Step 1 of 3 · Saving Tag ID…");
        const typed = label;
        const renamed = await renameTagId(issued.tagId, label.trim(), await identity());
        if (renamed.kind !== "renamed") {
          setStatusLine(null);
          setLabel(savedLabel ?? "");
          setProblemTitle("Tag ID not saved");
          setProblem(
            idRefusedNote(
              renamed.message,
              typed,
              savedLabel,
              pendingOverwrite ? "Rewrite tag" : "Write to tag",
            ),
          );
          return;
        }
        setSavedLabel(renamed.label);
        setLabel(renamed.label);
      }

      // Step 2: Write to chip and verify hardware read-back.
      setStatusLine(
        pendingOverwrite
          ? "Step 2 of 3 · Hold the unrecognised tag steady against the top back of your phone…"
          : "Step 2 of 3 · Hold the tag steady against the top back of your phone…",
      );
      const result = await writeTagPayload(issued.payload, WRITE_PROMPT, {
        lock,
        allowOverwritePayload: pendingOverwrite ?? undefined,
      });

      if (result.kind === "written") {
        setPendingOverwrite(null);
        await confirmWithServer(result.locked, result.lockFailed);
        return;
      }

      setStatusLine(null);
      if (result.kind === "occupied") {
        const check = await resolveTag(result.existingPayload, await identity());
        if (check.kind === "resolved") {
          if (canRewriteResolution(check.resolution.result)) {
            setPendingOverwrite(result.existingPayload);
            setProblemTitle("Unrecognised tag");
            setProblem(
              `This tag holds data IdentiPet does not recognise. Tap "Rewrite tag" and hold the same tag again to overwrite it as ${savedLabel ?? "this replacement"}.`,
            );
            return;
          }
          setPendingOverwrite(null);
          setProblemTitle("Tag left alone");
          setProblem(occupiedTagReason(check.resolution));
          return;
        }
        setProblemTitle("Tag already holds data");
        setProblem(
          "That tag already carries data and could not be checked right now. Connect and try again, or use an empty tag.",
        );
      } else if (result.kind === "empty") {
        // Rewrite never touches an empty tag; offer the ordinary write instead.
        setPendingOverwrite(null);
        setProblemTitle("Empty tag — not rewritten");
        setProblem(
          `This tag is empty, so nothing was rewritten. Rewrite only works on a tag that has an ID IdentiPet does not recognise. To give this empty tag ${savedLabel ?? "the new ID"}, tap "Write to tag".`,
        );
      } else if (result.kind === "error") {
        setProblemTitle("Not written");
        setProblem(result.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function retryConfirm() {
    if (busy || !written) return;
    setBusy(true);
    setProblem(null);
    try {
      await confirmWithServer(written.locked, written.lockFailed);
    } finally {
      setBusy(false);
    }
  }

  const rewriting = pendingOverwrite !== null;

  return (
    <Card>
      <CardTitle>{rewriting ? "Rewrite replacement tag" : "Write replacement tag"}</CardTitle>
      <Hint>
        The old tag is retired. 1. Check or edit the Tag ID below. 2. Tap{" "}
        {rewriting ? '"Rewrite tag"' : '"Write to tag"'} and hold the tag steady until confirmed.
      </Hint>

      {written ? (
        <>
          <Banner tone={written.lockFailed ? "warn" : "ok"} title="Written to chip">
            <Text style={styles.bodyText}>
              {savedLabel ? `Tag ${savedLabel} is written on the chip. ` : ""}
              Confirmation with the server did not finish yet.
            </Text>
          </Banner>
          {problem ? (
            <Banner tone="bad" title="Not confirmed yet">
              <Text style={styles.bodyText}>{problem}</Text>
            </Banner>
          ) : null}
          <Button label="Retry confirmation" onPress={() => void retryConfirm()} busy={busy} />
        </>
      ) : (
        <>
          <Field
            label="Tag ID"
            value={label}
            onChangeText={setLabel}
            hint="Saved automatically when you tap write."
            placeholder="e.g. CDO-000018"
            autoCapitalize="none"
          />

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
            <Chip
              label={lock ? "Will lock permanently" : "Leave rewritable"}
              active={lock}
              onPress={() => setLock((on) => !on)}
            />
          </View>
          <Hint>
            {lock
              ? "Locking is permanent and cannot be undone."
              : "Recommended: keeps the tag rewritable later."}
          </Hint>

          {statusLine ? (
            <Banner tone="info" title="Working">
              <Text style={styles.bodyText}>{statusLine}</Text>
            </Banner>
          ) : null}

          {problem ? (
            <Banner
              tone={problemTitle === "Unrecognised tag" ? "info" : "warn"}
              title={problemTitle}
            >
              <Text style={styles.bodyText}>{problem}</Text>
            </Banner>
          ) : null}

          <Button
            label={rewriting ? "Rewrite tag" : "Write to tag"}
            icon="nfc"
            onPress={() => void writeAndConfirm()}
            busy={busy}
          />
        </>
      )}
    </Card>
  );
}
