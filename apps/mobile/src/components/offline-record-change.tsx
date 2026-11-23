import { useCallback, useEffect, useState } from "react";
import { Alert, View } from "react-native";
import { Text } from "./text";
import type { DeviceOwnerDetail, DevicePetDetail } from "@identipet/domain";
import {
  fieldErrorsFrom,
  ownerUpdatePayloadSchema,
  petUpdatePayloadSchema,
} from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Field, Hint, useStyles } from "./ui";
import { Select } from "./select";
import { SyncBadge } from "./sync-badge";
import {
  CaptureNotSaved,
  pendingRecordChanges,
  queueRecordChange,
  workScope,
  type QueueItem,
} from "../outbox";

/**
 * Editing or archiving a record ALREADY in the register, with no signal.
 *
 * Shown on a saved copy to staff who may amend verified records. Only what the
 * phone holds can be edited: an animal's name, species, sex, breed, colour and
 * markings; a household's name. Contact details and the street address are
 * not on the phone, so they wait for a signal.
 *
 * The change is queued with the version of the copy it was made on. The server
 * applies it only if the record has not changed since; otherwise it comes back
 * as a conflict and the Queue says so — the saved copy is never taken as the
 * truth over what the office holds, and nothing is merged silently.
 */

const SPECIES = [
  { id: "dog", label: "Dog" },
  { id: "cat", label: "Cat" },
  { id: "other", label: "Other" },
] as const;
const SEXES = [
  { id: "male", label: "Male" },
  { id: "female", label: "Female" },
  { id: "unknown", label: "Unknown" },
] as const;

type Props =
  | { kind: "pet"; record: DevicePetDetail; onQueued?: () => void }
  | { kind: "owner"; record: DeviceOwnerDetail; onQueued?: () => void };

export function OfflineRecordChange(props: Props) {
  const styles = useStyles();
  const { kind, record } = props;
  const [pending, setPending] = useState<QueueItem[]>([]);
  const [mode, setMode] = useState<"idle" | "edit" | "archive">("idle");
  const [form, setForm] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setPending(await pendingRecordChanges(kind, record.id));
  }, [kind, record.id]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const original: Record<string, string> =
    kind === "pet"
      ? {
          name: record.name,
          species: record.species,
          sex: (record as DevicePetDetail).sex ?? "unknown",
          breed: record.breed ?? "",
          color: record.color ?? "",
          distinguishingMarks: record.markings ?? "",
        }
      : {
          firstName: (record as DeviceOwnerDetail).firstName,
          middleName: (record as DeviceOwnerDetail).middleName ?? "",
          lastName: (record as DeviceOwnerDetail).lastName,
        };

  // A copy saved before versions were kept cannot be edited safely offline.
  if (!record.version) {
    return (
      <Card>
        <CardTitle>Change this record (no connection)</CardTitle>
        <Hint>
          This saved copy was made before offline editing existed. Open the record once with a
          signal, then it can be changed offline.
        </Hint>
      </Card>
    );
  }

  const set = (key: string) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const field = (key: string, label: string) => (
    <Field
      label={label}
      value={form[key] ?? ""}
      onChangeText={set(key)}
      error={errors[key]?.join(" ")}
    />
  );

  async function queueEdit() {
    setProblem(null);
    // Only what changed travels: the server keeps everything else as it is.
    const patch = Object.fromEntries(
      Object.entries(form).filter(([key, value]) => value !== original[key]),
    );
    const schema = kind === "pet" ? petUpdatePayloadSchema : ownerUpdatePayloadSchema;
    const parsed = schema.safeParse(patch);
    if (!parsed.success) {
      const fieldErrors = fieldErrorsFrom(parsed.error);
      setErrors(fieldErrors);
      if (Object.keys(fieldErrors).length === 0) setProblem("Nothing was changed.");
      return;
    }
    setBusy(true);
    try {
      await queueRecordChange(
        kind === "pet"
          ? ({ entity: "pet_update", petId: record.id, payload: parsed.data } as never)
          : ({ entity: "owner_update", ownerId: record.id, payload: parsed.data } as never),
        record.version,
        workScope(),
        record.name,
      );
      setMode("idle");
      setErrors({});
      await reload();
      props.onQueued?.();
    } catch (error) {
      setProblem(
        error instanceof CaptureNotSaved
          ? error.message
          : "This phone could not save the change. Nothing was lost; try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  function confirmArchive() {
    Alert.alert(
      `Archive ${record.name}?`,
      "It is archived when there is a signal, if nobody has changed the record meanwhile. It can be restored from the archive.",
      [
        { text: "Keep", style: "cancel" },
        { text: "Archive", style: "destructive", onPress: () => void queueArchive() },
      ],
    );
  }

  async function queueArchive() {
    setProblem(null);
    setBusy(true);
    try {
      const payload = reason.trim() ? { reason: reason.trim() } : {};
      await queueRecordChange(
        kind === "pet"
          ? ({ entity: "pet_archive", petId: record.id, payload } as never)
          : ({ entity: "owner_archive", ownerId: record.id, payload } as never),
        record.version,
        workScope(),
        record.name,
      );
      setMode("idle");
      setReason("");
      await reload();
      props.onQueued?.();
    } catch (error) {
      setProblem(
        error instanceof CaptureNotSaved
          ? error.message
          : "This phone could not save the archive. Nothing was lost; try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle>Change this record (no connection)</CardTitle>
      {pending.map((item) => (
        <View key={item.operation.clientOperationId} style={{ gap: 4 }}>
          <Text style={styles.bodyText}>
            {item.operation.entity.endsWith("_archive") ? "Archive" : "Edit"} saved on this phone
          </Text>
          <SyncBadge state={item.state} needsAttention={Boolean(item.needsAttention)} />
          {item.lastError ? <Hint>{item.lastError}</Hint> : null}
        </View>
      ))}

      {mode === "idle" ? (
        <View style={{ gap: 8 }}>
          <Hint>
            {kind === "pet"
              ? "Name, species, sex, breed, colour and markings can be changed offline."
              : "The household's name can be changed offline. Contact details and address need a signal."}
          </Hint>
          <Button
            label={kind === "pet" ? "Edit this animal offline" : "Edit this household offline"}
            variant="secondary"
            onPress={() => {
              setForm(original);
              setErrors({});
              setMode("edit");
            }}
          />
          <Button label="Archive offline" variant="secondary" onPress={() => setMode("archive")} />
        </View>
      ) : mode === "edit" ? (
        <View style={{ gap: 8 }}>
          {kind === "pet" ? (
            <>
              {field("name", "Name")}
              <Select
                label="Species"
                value={(form.species ?? "dog") as (typeof SPECIES)[number]["id"]}
                options={[...SPECIES]}
                onChange={set("species")}
              />
              <Select
                label="Sex"
                value={(form.sex ?? "unknown") as (typeof SEXES)[number]["id"]}
                options={[...SEXES]}
                onChange={set("sex")}
              />
              {field("breed", "Breed")}
              {field("color", "Colour")}
              {field("distinguishingMarks", "Markings")}
            </>
          ) : (
            <>
              {field("firstName", "First name")}
              {field("middleName", "Middle name")}
              {field("lastName", "Last name")}
            </>
          )}
          <Button label="Save on this phone" onPress={() => void queueEdit()} busy={busy} />
          <Button label="Cancel" variant="secondary" onPress={() => setMode("idle")} />
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          <Field label="Reason (optional)" value={reason} onChangeText={setReason} />
          <Button label="Archive when back online" onPress={confirmArchive} busy={busy} />
          <Button label="Cancel" variant="secondary" onPress={() => setMode("idle")} />
        </View>
      )}

      {problem ? (
        <Banner tone="bad" title="Not saved">
          <Text style={styles.bodyText}>{problem}</Text>
        </Banner>
      ) : null}
    </Card>
  );
}
