import { useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import { fieldErrorsFrom, ownerInputSchema, petInputSchema } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Field, Hint, useStyles } from "./ui";
import { Select } from "./select";
import { CaptureNotSaved, resubmitCorrected, type QueueItem } from "../outbox";
import { retargetPhotosFor } from "../photos";
import { retargetTagLinksFor } from "../tag-links";
import type { StaffScope } from "../scope";

/**
 * Fix and resend a household or animal the server refused.
 *
 * Opens on the capture as it was sent, with the server's reason above it. On
 * save, a NEW capture is queued (`resubmitCorrected`) and the refused one is
 * kept, marked as corrected, so the history of what was sent and why it was
 * refused stays on the phone. A household's queued animals and location are
 * moved onto the corrected household, so they are sent after it.
 *
 * The form checks the same rules as the capture screens before saving; the
 * server checks them again when it arrives.
 */

type OwnerDraft = Extract<QueueItem["operation"], { entity: "owner_draft" }>;
type PetDraft = Extract<QueueItem["operation"], { entity: "pet_draft" }>;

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

const petFieldsSchema = petInputSchema.omit({ ownerId: true });

export function canCorrect(item: QueueItem): boolean {
  return (
    item.state === "failed" &&
    item.needsAttention === true &&
    !item.correctedBy &&
    item.reason !== "parent_rejected" &&
    (item.operation.entity === "owner_draft" || item.operation.entity === "pet_draft")
  );
}

export function CorrectCapture({
  item,
  scope,
  onDone,
  onCancel,
}: {
  item: QueueItem;
  scope: StaffScope;
  onDone: (label: string) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const op = item.operation;
  const isOwner = op.entity === "owner_draft";
  const [form, setForm] = useState<Record<string, string>>(() => {
    const payload = (op as OwnerDraft | PetDraft).payload as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(payload)
        .filter(([key]) => key !== "ownerId")
        .map(([key, value]) => [key, value == null ? "" : String(value)]),
    );
  });
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (key: string) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const field = (key: string, label: string, extra: Record<string, unknown> = {}) => (
    <Field
      label={label}
      value={form[key] ?? ""}
      onChangeText={set(key)}
      error={errors[key]?.join(" ")}
      {...extra}
    />
  );

  async function save() {
    setProblem(null);
    setBusy(true);
    try {
      if (isOwner) {
        const parsed = ownerInputSchema.safeParse(form);
        if (!parsed.success) {
          setErrors(fieldErrorsFrom(parsed.error));
          return;
        }
        await resubmitCorrected(
          op.clientOperationId,
          { entity: "owner_draft", payload: parsed.data },
          scope,
        );
        onDone([parsed.data.firstName, parsed.data.lastName].filter(Boolean).join(" "));
      } else {
        const pet = op as PetDraft;
        const parsed = petFieldsSchema.safeParse(form);
        if (!parsed.success) {
          setErrors(fieldErrorsFrom(parsed.error));
          return;
        }
        // The same household reference as before: an id, or the operation creating it.
        const ownerId = pet.payload.ownerId;
        const corrected = await resubmitCorrected(
          op.clientOperationId,
          {
            entity: "pet_draft",
            ...(pet.ownerClientOperationId
              ? { ownerClientOperationId: pet.ownerClientOperationId }
              : {}),
            payload: ownerId ? { ...parsed.data, ownerId } : parsed.data,
          } as never,
          scope,
        );
        // Its waiting photograph and collar tag follow it to the correction.
        await retargetPhotosFor(op.clientOperationId, corrected.clientOperationId);
        await retargetTagLinksFor(op.clientOperationId, corrected.clientOperationId);
        onDone(parsed.data.name);
      }
    } catch (error) {
      setProblem(
        error instanceof CaptureNotSaved
          ? error.message
          : "This phone could not save the correction. Nothing was lost; try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle>{isOwner ? "Fix this household" : "Fix this animal"}</CardTitle>
      {item.lastError ? (
        <Banner tone="warn" title="Why it was refused">
          <Text style={styles.bodyText}>{item.lastError}</Text>
        </Banner>
      ) : null}
      <Hint>
        The corrected copy is sent as a new capture. The refused one stays in the Queue, marked as
        corrected.
      </Hint>
      <View style={{ gap: 8 }}>
        {isOwner ? (
          <>
            {field("firstName", "First name")}
            {field("middleName", "Middle name")}
            {field("lastName", "Last name")}
            {field("contactNumber", "Contact number", { keyboardType: "phone-pad" })}
            {field("email", "Email", { autoCapitalize: "none", keyboardType: "email-address" })}
            {field("addressLine", "Street address")}
          </>
        ) : (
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
            {field("birthDate", "Birth date (YYYY-MM-DD)")}
            {field("distinguishingMarks", "Markings")}
          </>
        )}
      </View>
      {problem ? (
        <Banner tone="bad" title="Not saved">
          <Text style={styles.bodyText}>{problem}</Text>
        </Banner>
      ) : null}
      <Button label="Save and resend" onPress={() => void save()} busy={busy} />
      <Button label="Cancel" variant="secondary" onPress={onCancel} disabled={busy} />
    </Card>
  );
}
