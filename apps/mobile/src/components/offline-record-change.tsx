import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, View } from "react-native";
import { Text, TextInput } from "./text";
import {
  CDO_BARANGAYS,
  fieldErrorsFrom,
  isPetSexChoice,
  ownerUpdatePayloadSchema,
  petUpdatePayloadSchema,
  type DeviceOwnerDetail,
  type DevicePetDetail,
  type PetSexChoice,
  type UserRole,
} from "@identipet/domain";
import { PET_SEX_OPTIONS } from "../pet-sex";
import { Badge, Banner, Button, Card, CardTitle, Field, Hint, useStyles } from "./ui";
import { Select } from "./select";
import { SyncBadge } from "./sync-badge";
import { useBarangayList } from "../barangay-list";
import { viewerCan } from "../auth";
import { useSession } from "../use-session";
import type { RequestIdentity } from "../api";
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
 * Shown on a saved copy to staff who may amend verified records. Every field
 * held on this phone can be edited: an animal's name, species, sex, breed,
 * colour and markings; a household's name and barangay. Fields not stored on
 * the phone stay visible and disabled with a one-line explanation.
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

type Props =
  | {
      kind: "pet";
      record: DevicePetDetail;
      role?: UserRole;
      identity?: () => Promise<RequestIdentity>;
      onQueued?: () => void;
    }
  | {
      kind: "owner";
      record: DeviceOwnerDetail;
      role?: UserRole;
      identity?: () => Promise<RequestIdentity>;
      onQueued?: () => void;
    };

function DisabledField({
  label,
  value,
  reason,
}: {
  label: string;
  value?: string | null;
  reason: string;
}) {
  const styles = useStyles();
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        value={value && value.trim() !== "" ? value : "Not stored on this phone"}
        editable={false}
        aria-disabled
        accessibilityLabel={label}
        accessibilityState={{ disabled: true }}
        style={[styles.input, { opacity: 0.6 }]}
      />
      <Text style={styles.fieldHint}>{reason}</Text>
    </View>
  );
}

function describeQueuedChange(item: QueueItem): string {
  const op = item.operation;
  if (op.entity === "owner_archive" || op.entity === "pet_archive") {
    return op.payload.reason ? `Archive (${op.payload.reason})` : "Archive";
  }
  if (op.entity === "owner_update" || op.entity === "pet_update") {
    const keys = Object.keys(op.payload);
    const when = item.localSavedAt ? new Date(item.localSavedAt).toLocaleTimeString() : null;
    return [keys.length > 0 ? `Edited: ${keys.join(", ")}` : "Edit saved", when]
      .filter(Boolean)
      .join(" · ");
  }
  return "Change saved";
}

export function OfflineRecordChange(props: Props) {
  const styles = useStyles();
  const { session } = useSession();
  const { kind, record, role } = props;
  const canEdit =
    role || session
      ? viewerCan(session, role ?? "veterinary_staff", "edit_verified_records")
      : true;

  const [pending, setPending] = useState<QueueItem[]>([]);
  const [mode, setMode] = useState<"idle" | "edit" | "archive">("idle");
  const [form, setForm] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const resolvedIdentity = useCallback(
    async (): Promise<RequestIdentity> =>
      props.identity ? props.identity() : { baseUrl: "", role: role ?? "veterinary_staff" },
    [props.identity, role],
  );
  const { data: barangays } = useBarangayList(resolvedIdentity);

  const reload = useCallback(async () => {
    setPending(await pendingRecordChanges(kind, record.id));
  }, [kind, record.id]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const effective = useMemo(() => {
    const base: Record<string, string> =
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
            barangayId: (record as DeviceOwnerDetail).barangayId ?? "",
          };

    for (const item of pending) {
      if (item.state === "failed" && item.needsAttention) continue;
      if (kind === "pet" && item.operation.entity === "pet_update") {
        for (const [key, value] of Object.entries(item.operation.payload)) {
          if (value !== undefined) base[key] = value == null ? "" : String(value);
        }
      } else if (kind === "owner" && item.operation.entity === "owner_update") {
        for (const [key, value] of Object.entries(item.operation.payload)) {
          if (value !== undefined) base[key] = value == null ? "" : String(value);
        }
      }
    }
    return base;
  }, [kind, pending, record]);

  if (!canEdit) return null;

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

  const barangayOptions = (barangays?.rows ?? []).map(({ id, name }) => ({ id, label: name }));
  if (
    kind === "owner" &&
    form.barangayId &&
    !barangayOptions.some(({ id }) => id === form.barangayId)
  ) {
    const ownerRec = record as DeviceOwnerDetail;
    const label =
      form.barangayId === ownerRec.barangayId
        ? ownerRec.barangayName
        : CDO_BARANGAYS.find(({ id }) => id === form.barangayId)?.name;
    barangayOptions.push({ id: form.barangayId, label: label ?? "Current barangay" });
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
    // Only what changed since the latest saved/queued state travels.
    const patch = Object.fromEntries(
      Object.entries(form).filter(([key, value]) => value !== effective[key]),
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
        <View key={item.operation.clientOperationId} style={{ gap: 4, marginTop: 6 }}>
          <Text style={styles.bodyText}>{describeQueuedChange(item)}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <SyncBadge state={item.state} needsAttention={Boolean(item.needsAttention)} />
            {item.operation.entity.endsWith("_update") && item.state !== "synced" ? (
              <Badge tone="info" mark="ring">
                Edited, waiting to sync
              </Badge>
            ) : null}
          </View>
          {item.lastError ? <Hint>{item.lastError}</Hint> : null}
        </View>
      ))}

      {mode === "idle" ? (
        <View style={{ gap: 8 }}>
          <Hint>
            {kind === "pet"
              ? "Name, species, sex, breed, colour and markings can be changed offline."
              : "Name and barangay can be changed offline. Contact details and street address wait for a signal."}
          </Hint>
          <Button
            label={kind === "pet" ? "Edit this animal offline" : "Edit this household offline"}
            variant="secondary"
            onPress={() => {
              // An old "Not recorded" sex starts blank: it must be chosen to save.
              setForm(
                kind === "pet" && !isPetSexChoice(effective.sex)
                  ? { ...effective, sex: "" }
                  : effective,
              );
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
              <View style={{ marginTop: 12, gap: 6 }}>
                <Text style={styles.label}>Sex</Text>
                <Select<PetSexChoice | "">
                  label="Sex"
                  value={(form.sex ?? "") as PetSexChoice | ""}
                  options={[{ id: "", label: "Choose…" }, ...PET_SEX_OPTIONS]}
                  onChange={set("sex")}
                />
                {errors.sex ? <Text style={styles.error}>{errors.sex.join(" ")}</Text> : null}
              </View>
              {field("breed", "Breed")}
              {field("color", "Colour")}
              {field("distinguishingMarks", "Markings")}
              <DisabledField
                label="Birth date"
                value={(record as DevicePetDetail).birthDate}
                reason="Birth date is not stored in the saved copy — edit when online."
              />
              <DisabledField
                label="Household"
                value={(record as DevicePetDetail).ownerName}
                reason="Moving an animal to another household requires a connection."
              />
              <DisabledField
                label="Photograph"
                value={null}
                reason="Existing photographs are not stored on this phone — manage when online."
              />
            </>
          ) : (
            <>
              {field("firstName", "First name")}
              {field("middleName", "Middle name")}
              {field("lastName", "Last name")}
              <View style={{ marginTop: 12, gap: 6 }}>
                <Text style={styles.label}>Barangay</Text>
                <Select
                  label="Barangay"
                  value={form.barangayId ?? ""}
                  options={[{ id: "", label: "No barangay" }, ...barangayOptions]}
                  onChange={set("barangayId")}
                />
                {errors.barangayId ? (
                  <Text style={styles.error}>{errors.barangayId.join(" ")}</Text>
                ) : null}
              </View>
              <DisabledField
                label="Contact number"
                value={(record as DeviceOwnerDetail).contactNumber}
                reason="Contact numbers are not stored on this phone for privacy — edit when online."
              />
              <DisabledField
                label="Email"
                value={(record as DeviceOwnerDetail).email}
                reason="Email addresses are not stored on this phone — edit when online."
              />
              <DisabledField
                label="Street address"
                value={(record as DeviceOwnerDetail).addressLine}
                reason="Street addresses are not stored on this phone — edit when online."
              />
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
