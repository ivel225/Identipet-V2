import { useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import type { DeviceTagSummary } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint, useStyles } from "./ui";
import { readTagPayload, writeTagPayload } from "../nfc";
import { actOnTag, type RequestIdentity, type StockTagIssued } from "../api";
import { useTheme } from "../use-theme";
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

const WRITE_PROMPT = "Hold the new tag against the top of your phone.";
const CONFIRM_PROMPT = "Hold the new tag against the phone again to confirm it.";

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

        <Field
          label="Reason"
          value={reason}
          onChangeText={setReason}
          multiline
          hint="At least 10 characters. This is what somebody reads months later."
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
  const theme = useTheme();
  const [lock, setLock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [written, setWritten] = useState<{ locked: boolean; lockFailed?: boolean } | null>(null);

  /*
    Leaving now loses something nobody can recover: the code exists in this
    component's state and on the chip, if it got that far, and nowhere else.
  */
  useUnsavedChanges(
    written
      ? "The new tag is written but not confirmed, so it does not resolve yet. Confirm it before leaving, or scan it on the Scan tab later."
      : "The replacement code has not been written to a tag. If you leave now it cannot be shown again, and the new tag will have to be replaced.",
  );

  async function write() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await writeTagPayload(issued.payload, WRITE_PROMPT, { lock });

      if (result.kind === "written") {
        setWritten({ locked: result.locked, lockFailed: result.lockFailed });
      } else if (result.kind === "occupied") {
        setProblem("That tag already carries data. Use a blank one.");
      } else if (result.kind === "error") {
        setProblem(result.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const read = await readTagPayload(CONFIRM_PROMPT);

      if (read.kind === "cancelled") return;
      if (read.kind !== "read") {
        setProblem(
          read.kind === "empty"
            ? "That tag carries nothing this app can read. Write it first."
            : read.message,
        );
        return;
      }

      if (read.payload !== issued.payload) {
        setProblem("That is a different tag. Hold the one you just wrote.");
        return;
      }

      const result = await actOnTag(
        issued.tagId,
        "verify",
        { payload: read.payload },
        await identity(),
      );

      if (result.kind === "done") {
        onConfirmed(result.message);
      } else {
        setProblem(result.message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle>Write the replacement</CardTitle>
      <Hint>
        {issued.label
          ? `This is tag ${issued.label}. The old one is retired.`
          : "The old tag is retired."}{" "}
        The code below is shown once and is not stored anywhere else — write it to the collar before
        leaving this screen.
      </Hint>

      {/* `monospace` is remapped to the bundled Geist Mono by `Text`. */}
      <Text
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
        {issued.payload}
      </Text>

      {problem ? (
        <Banner tone="bad" title="Not done">
          <Text style={styles.bodyText}>{problem}</Text>
        </Banner>
      ) : null}

      {written ? (
        <>
          <Banner
            tone={written.lockFailed ? "warn" : "ok"}
            title={written.lockFailed ? "Written, not locked" : "Written"}
          >
            <Text style={styles.bodyText}>
              {written.lockFailed
                ? "The code is on the tag but it could not be locked. It can still be confirmed."
                : written.locked
                  ? "The code is on the tag and the tag is locked."
                  : "The code is on the tag."}
            </Text>
          </Banner>
          <Hint>{CONFIRM_PROMPT}</Hint>
          <Button label="Tap the tag to confirm" onPress={() => void confirm()} busy={busy} />
        </>
      ) : (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
            <Chip
              label={lock ? "Will be locked" : "Not locked"}
              active={lock}
              onPress={() => setLock((on) => !on)}
            />
          </View>
          <Hint>
            Locking is permanent and cannot be undone. A locked collar can never be rewritten.
          </Hint>
          <Button label="Write to tag" onPress={() => void write()} busy={busy} />
        </>
      )}
    </Card>
  );
}
