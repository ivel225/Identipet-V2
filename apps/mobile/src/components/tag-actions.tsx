import { useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import type { DeviceTagSummary, UserRole } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint, useStyles } from "./ui";
import { actOnTag, type RequestIdentity } from "../api";
import {
  DEFAULT_TAG_WRITE_SETTINGS,
  TagAssign,
  TagWriteOptions,
  type TagReplacement,
  type TagWriteTarget,
} from "./tag-assign";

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

const QUICK_REASONS = ["Lost collar tag", "Damaged collar tag", "Tag was overwritten"] as const;

type Mode = "replace" | "storage" | "deactivate";

const TITLES: Record<Mode, string> = {
  replace: "Replace and write new tag",
  storage: "Replace from storage",
  deactivate: "Deactivate this tag",
};

const EXPLANATIONS: Record<Mode, string> = {
  replace: "Write and verify a blank collar. The old collar is retired when the new one is linked.",
  storage:
    "A tag the office already numbered and wrote takes this one's place. Type the ID printed on it. Nothing needs writing.",
  deactivate:
    "The collar is retired with no replacement. Scanning it will say the tag is inactive rather than unknown.",
};

export function TagActions({
  tag,
  identity,
  onChanged,
  onReplacementRequested,
  canWriteNew,
}: {
  tag: DeviceTagSummary;
  identity: () => Promise<RequestIdentity>;
  /** Called once the record has changed, so the screen can reload it. */
  onChanged: () => void;
  onReplacementRequested: (replacement: TagReplacement) => void;
  canWriteNew: boolean;
}) {
  const styles = useStyles();
  const [mode, setMode] = useState<Mode | null>(null);
  const [reason, setReason] = useState("");
  const [storageId, setStorageId] = useState("");
  const [settings, setSettings] = useState(DEFAULT_TAG_WRITE_SETTINGS);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  function reset() {
    setMode(null);
    setReason("");
    setStorageId("");
    setSettings(DEFAULT_TAG_WRITE_SETTINGS);
    setProblem(null);
  }

  async function run(action: Mode) {
    if (busy || reason.trim().length < 10) return;
    if (action === "replace") {
      if (!canWriteNew) return;
      onReplacementRequested({ oldTagId: tag.id, reason: reason.trim(), settings });
      reset();
      return;
    }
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

        {mode === "replace" ? (
          <TagWriteOptions settings={settings} onChange={setSettings} disabled={busy} />
        ) : null}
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

      {canWriteNew ? (
        <Button
          label="Replace with a new tag"
          variant="secondary"
          onPress={() => {
            setNote(null);
            setMode("replace");
          }}
        />
      ) : null}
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

/** Mounted only by the explicit Replace and write button on the old collar. */
export function ReplacementWriter({
  replacement,
  baseUrl,
  role,
  target,
  onConfirmed,
  onDone,
}: {
  replacement: TagReplacement;
  baseUrl: string;
  role: UserRole;
  target: TagWriteTarget;
  onConfirmed: () => void;
  onDone: () => void;
}) {
  return (
    <TagAssign
      baseUrl={baseUrl}
      role={role}
      target={target}
      replacement={replacement}
      initialSettings={replacement.settings}
      autoStart
      writeLabel="Replace and write new tag"
      onConfirmed={onConfirmed}
      onDone={onDone}
    />
  );
}
