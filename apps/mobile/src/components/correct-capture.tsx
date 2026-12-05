import { useCallback, useState } from "react";
import { Image, Pressable, View } from "react-native";
import * as Location from "expo-location";
import { Text } from "./text";
import {
  CDO_BARANGAYS,
  accuracyAdvice,
  fieldErrorsFrom,
  isPetSexChoice,
  ownerInputSchema,
  petInputSchema,
  type Capability,
  type PetSexChoice,
  type UserRole,
} from "@identipet/domain";
import { PET_SEX_OPTIONS } from "../pet-sex";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint, useStyles } from "./ui";
import { Select } from "./select";
import {
  CaptureNotSaved,
  editCapture,
  resubmitCorrected,
  type EditCaptureResult,
  type QueueItem,
} from "../outbox";
import { canCorrect } from "../field-access-copy";
import {
  capturePhoto,
  discardPhotosFor,
  enqueuePhoto,
  retargetPhotosFor,
  type CaptureResult,
  type QueuedPhoto,
} from "../photos";
import { useBarangayList } from "../barangay-list";
import type { RequestIdentity } from "../api";
import type { OwnerDraft, PetDraft } from "../local-records";
import { useTheme } from "../use-theme";
import { UNSAVED_INPUT, useUnsavedChanges } from "../unsaved";

export { canCorrect };
import { retargetTagLinksFor } from "../tag-links";
import type { StaffScope } from "../scope";

/**
 * Fix and resend a household or animal the server refused, and edit-in-place
 * forms for waiting drafts.
 */

type OwnerDraftOp = Extract<QueueItem["operation"], { entity: "owner_draft" }>;
type PetDraftOp = Extract<QueueItem["operation"], { entity: "pet_draft" }>;

const SPECIES = [
  { id: "dog", label: "Dog" },
  { id: "cat", label: "Cat" },
  { id: "other", label: "Other" },
] as const;
const petFieldsSchema = petInputSchema.omit({ ownerId: true });

export function CorrectCapture({
  item,
  scope,
  role = "veterinary_staff",
  identity,
  onDone,
  onCancel,
}: {
  item: QueueItem;
  scope: StaffScope;
  role?: UserRole;
  identity?: () => Promise<RequestIdentity>;
  onDone: (label: string) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const op = item.operation;
  const isOwner = op.entity === "owner_draft";
  const resolvedIdentity = useCallback(
    async (): Promise<RequestIdentity> =>
      identity ? identity() : { baseUrl: scope.deployment, role },
    [identity, role, scope.deployment],
  );
  const { data: barangays } = useBarangayList(resolvedIdentity);
  const [form, setForm] = useState<Record<string, string>>(() => {
    const payload = (op as OwnerDraftOp | PetDraftOp).payload as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(payload)
        .filter(([key]) => key !== "ownerId")
        .map(([key, value]) => [
          key,
          // A waiting "Unknown" sex starts blank: it must be chosen to resend.
          key === "sex" ? (isPetSexChoice(value) ? value : "") : value == null ? "" : String(value),
        ]),
    );
  });
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const barangayOptions = (barangays?.rows ?? []).map(({ id, name }) => ({ id, label: name }));
  if (isOwner && form.barangayId && !barangayOptions.some(({ id }) => id === form.barangayId)) {
    const selected = CDO_BARANGAYS.find(({ id }) => id === form.barangayId);
    barangayOptions.push({ id: form.barangayId, label: selected?.name ?? "Current barangay" });
  }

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
        const pet = op as PetDraftOp;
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

/**
 * Edit an unsynced household capture in place, pre-filled with every entered
 * field (including barangay from the offline list and household location).
 */
export function DraftOwnerEditForm({
  draft,
  baseUrl,
  role,
  scope,
  capabilities,
  identity,
  onSaved,
  onCancel,
}: {
  draft: OwnerDraft;
  baseUrl: string;
  role: UserRole;
  scope?: StaffScope;
  capabilities?: readonly Capability[] | null;
  identity?: () => Promise<RequestIdentity>;
  onSaved: (result: EditCaptureResult) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const theme = useTheme();
  const resolvedIdentity = useCallback(
    async (): Promise<RequestIdentity> => (identity ? identity() : { baseUrl, role }),
    [baseUrl, identity, role],
  );
  const { data: barangays } = useBarangayList(resolvedIdentity);

  const initialForm = {
    firstName: draft.firstName,
    middleName: draft.middleName ?? "",
    lastName: draft.lastName,
    contactNumber: draft.contactNumber ?? "",
    email: draft.email ?? "",
    addressLine: draft.addressLine ?? "",
    barangayId: draft.barangayId ?? "",
  };
  const [form, setForm] = useState(initialForm);
  const [consent, setConsent] = useState(Boolean(draft.location));
  const [reading, setReading] = useState<{
    longitude: number;
    latitude: number;
    accuracyM: number | null;
  } | null>(
    draft.location
      ? {
          longitude: draft.location.longitude,
          latitude: draft.location.latitude,
          accuracyM: draft.location.accuracyM,
        }
      : null,
  );
  const [locating, setLocating] = useState(false);
  const [locationProblem, setLocationProblem] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [opened] = useState(() =>
    JSON.stringify({
      form: initialForm,
      reading: draft.location
        ? {
            longitude: draft.location.longitude,
            latitude: draft.location.latitude,
            accuracyM: draft.location.accuracyM,
          }
        : null,
    }),
  );
  useUnsavedChanges(JSON.stringify({ form, reading }) !== opened ? UNSAVED_INPUT : null);

  const barangayOptions = (barangays?.rows ?? []).map(({ id, name }) => ({ id, label: name }));
  if (form.barangayId && !barangayOptions.some(({ id }) => id === form.barangayId)) {
    const selected =
      form.barangayId === draft.barangayId
        ? draft.barangayName
        : CDO_BARANGAYS.find(({ id }) => id === form.barangayId)?.name;
    barangayOptions.push({ id: form.barangayId, label: selected ?? "Current barangay" });
  }

  const set = (key: keyof typeof initialForm) => (value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  async function takeReading() {
    setLocationProblem(null);
    setLocating(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) {
        setLocationProblem("Location permission was declined.");
        return;
      }
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.LocationAccuracy.High,
      });
      setReading({
        longitude: pos.coords.longitude,
        latitude: pos.coords.latitude,
        accuracyM: pos.coords.accuracy,
      });
    } catch {
      setLocationProblem("Could not get a fix. Step outside, wait a moment, and try again.");
    } finally {
      setLocating(false);
    }
  }

  async function save() {
    setProblem(null);
    const parsed = ownerInputSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(fieldErrorsFrom(parsed.error));
      return;
    }
    if (reading && !consent) {
      setLocationProblem("The household must agree before their location is recorded.");
      return;
    }

    setErrors({});
    setBusy(true);
    try {
      const location =
        reading && consent
          ? ({
              longitude: reading.longitude,
              latitude: reading.latitude,
              accuracyM: reading.accuracyM,
              source: "device_gps",
              consentGiven: true,
            } as const)
          : draft.location && !reading
            ? ("clear" as const)
            : undefined;

      const result = await editCapture(
        draft.localId,
        { entity: "owner_draft", payload: parsed.data as Record<string, unknown>, location },
        { scope, role, capabilities },
      );
      onSaved(result);
    } catch (error) {
      setProblem(
        error instanceof CaptureNotSaved
          ? error.message
          : "This phone could not save the edit. Nothing was lost; try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle>Edit waiting household</CardTitle>
      <Hint>Updates this capture in place on this phone without creating a duplicate.</Hint>
      {problem ? (
        <Banner tone="bad" title="Not saved">
          <Text style={styles.bodyText}>{problem}</Text>
        </Banner>
      ) : null}

      <Field
        label="First name"
        value={form.firstName}
        onChangeText={set("firstName")}
        autoCapitalize="words"
        error={errors.firstName?.join(" ")}
      />
      <Field
        label="Middle name"
        value={form.middleName}
        onChangeText={set("middleName")}
        autoCapitalize="words"
        error={errors.middleName?.join(" ")}
      />
      <Field
        label="Last name"
        value={form.lastName}
        onChangeText={set("lastName")}
        autoCapitalize="words"
        error={errors.lastName?.join(" ")}
      />
      <Field
        label="Contact number"
        value={form.contactNumber}
        onChangeText={set("contactNumber")}
        keyboardType="phone-pad"
        hint="e.g. +63 917 555 0101"
        error={errors.contactNumber?.join(" ")}
      />
      <Field
        label="Email"
        value={form.email}
        onChangeText={set("email")}
        keyboardType="email-address"
        autoCapitalize="none"
        error={errors.email?.join(" ")}
      />
      <Field
        label="Street address"
        value={form.addressLine}
        onChangeText={set("addressLine")}
        error={errors.addressLine?.join(" ")}
      />

      <View style={{ marginTop: 12, gap: 6 }}>
        <Text style={styles.label}>Barangay</Text>
        <Select
          label="Barangay"
          value={form.barangayId}
          options={[{ id: "", label: "Choose a barangay" }, ...barangayOptions]}
          onChange={set("barangayId")}
        />
        {errors.barangayId ? <Text style={styles.error}>{errors.barangayId.join(" ")}</Text> : null}
      </View>

      <View
        style={{
          marginTop: 16,
          padding: 12,
          gap: 8,
          borderWidth: 1,
          borderColor: theme.color.border,
          borderRadius: theme.radius.md,
        }}
      >
        <Text style={styles.label}>Household location (optional)</Text>
        <Pressable
          onPress={() => setConsent((c) => !c)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: consent }}
          style={{ flexDirection: "row", gap: 10, paddingVertical: 6 }}
        >
          <View
            style={{
              width: 22,
              height: 22,
              borderRadius: 6,
              borderWidth: 2,
              borderColor: consent ? theme.color.primary : theme.color.borderStrong,
              backgroundColor: consent ? theme.color.primary : "transparent",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {consent ? <Text style={{ color: "#fff", fontWeight: "700" }}>✓</Text> : null}
          </View>
          <Text style={[styles.bodyText, { flex: 1 }]}>
            The household was asked and agreed to their location being recorded.
          </Text>
        </Pressable>

        {reading ? (
          <Banner tone={accuracyAdvice(reading.accuracyM) ? "warn" : "info"} title="Reading taken">
            <Text style={styles.bodyText}>
              {reading.longitude.toFixed(6)}, {reading.latitude.toFixed(6)}
              {reading.accuracyM != null ? ` · ±${Math.round(reading.accuracyM)} m` : ""}
            </Text>
          </Banner>
        ) : null}

        {locationProblem ? (
          <Banner tone="warn" title="No location recorded">
            <Text style={styles.bodyText}>{locationProblem}</Text>
          </Banner>
        ) : null}

        <Button
          label={reading ? "Take the reading again" : "Use current location"}
          variant="secondary"
          onPress={() => void takeReading()}
          busy={locating}
          disabled={!consent}
        />
        {reading ? (
          <Button
            label="Clear location"
            variant="secondary"
            onPress={() => setReading(null)}
            disabled={busy}
          />
        ) : null}
      </View>

      <Button label="Save changes" onPress={() => void save()} busy={busy} />
      <Button label="Cancel" variant="secondary" onPress={onCancel} disabled={busy} />
    </Card>
  );
}

/**
 * Edit an unsynced animal capture in place, pre-filled with every entered
 * field and its queued photograph.
 */
export function DraftPetEditForm({
  draft,
  currentPhoto,
  scope,
  role,
  capabilities,
  onSaved,
  onCancel,
}: {
  draft: PetDraft;
  currentPhoto: QueuedPhoto | null;
  scope?: StaffScope;
  role: UserRole;
  capabilities?: readonly Capability[] | null;
  onSaved: (result: EditCaptureResult) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const initialForm = {
    name: draft.name,
    species: draft.species,
    sex: isPetSexChoice(draft.sex) ? draft.sex : ("" as PetSexChoice | ""),
    breed: draft.breed ?? "",
    color: draft.color ?? "",
    birthDate: draft.birthDate ?? "",
    distinguishingMarks: draft.distinguishingMarks ?? "",
  };
  const [form, setForm] = useState(initialForm);
  const [newPhoto, setNewPhoto] = useState<CaptureResult | null>(null);
  const [removePhoto, setRemovePhoto] = useState(false);
  const [photoProblem, setPhotoProblem] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [opened] = useState(() => JSON.stringify(initialForm));
  useUnsavedChanges(
    JSON.stringify(form) !== opened || newPhoto !== null || removePhoto ? UNSAVED_INPUT : null,
  );

  const set = (key: keyof typeof initialForm) => (value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  async function takePhoto(source: "camera" | "library") {
    setPhotoProblem(null);
    try {
      const result = await capturePhoto(source);
      if (result.ok) {
        setNewPhoto(result);
        setRemovePhoto(false);
      } else if (!("cancelled" in result)) {
        setPhotoProblem(result.reason);
      }
    } catch {
      setPhotoProblem("The photograph could not be saved on this phone. Try again.");
    }
  }

  async function save() {
    setProblem(null);
    const parsed = petFieldsSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(fieldErrorsFrom(parsed.error));
      return;
    }

    setErrors({});
    setBusy(true);
    try {
      const result = await editCapture(
        draft.localId,
        { entity: "pet_draft", payload: parsed.data as Record<string, unknown> },
        { scope, role, capabilities },
      );
      // A queued photograph not yet uploaded is replaced or removed either way.
      if (removePhoto || newPhoto) await discardPhotosFor([draft.localId]);
      if (result.kind === "updated_in_place") {
        if (newPhoto) {
          await enqueuePhoto({
            petClientOperationId: draft.localId,
            fileUri: newPhoto.fileUri,
            byteLength: newPhoto.byteLength,
          });
        }
      } else if (newPhoto) {
        await enqueuePhoto({
          petId: result.entityId,
          fileUri: newPhoto.fileUri,
          byteLength: newPhoto.byteLength,
        });
      }
      onSaved(result);
    } catch (error) {
      setProblem(
        error instanceof CaptureNotSaved
          ? error.message
          : "This phone could not save the edit. Nothing was lost; try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  const shownPhotoUri = newPhoto ? newPhoto.fileUri : removePhoto ? null : currentPhoto?.fileUri;

  return (
    <Card>
      <CardTitle>Edit waiting animal</CardTitle>
      <Hint>Updates this capture in place on this phone without creating a duplicate.</Hint>
      {problem ? (
        <Banner tone="bad" title="Not saved">
          <Text style={styles.bodyText}>{problem}</Text>
        </Banner>
      ) : null}

      <Field
        label="Name"
        value={form.name}
        onChangeText={set("name")}
        autoCapitalize="words"
        error={errors.name?.join(" ")}
      />

      <Text style={styles.label}>Species</Text>
      <View
        style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
        accessibilityRole="radiogroup"
      >
        {SPECIES.map((option) => (
          <Chip
            key={option.id}
            label={option.label}
            active={form.species === option.id}
            onPress={() => set("species")(option.id)}
          />
        ))}
      </View>

      <Text style={styles.label}>Sex</Text>
      <View
        style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
        accessibilityRole="radiogroup"
      >
        {PET_SEX_OPTIONS.map((option) => (
          <Chip
            key={option.id}
            label={option.label}
            active={form.sex === option.id}
            onPress={() => set("sex")(option.id)}
          />
        ))}
      </View>
      {errors.sex?.length ? <Text style={styles.error}>{errors.sex.join(" ")}</Text> : null}

      <Field
        label="Breed"
        value={form.breed}
        onChangeText={set("breed")}
        autoCapitalize="words"
        error={errors.breed?.join(" ")}
      />
      <Field
        label="Colour"
        value={form.color}
        onChangeText={set("color")}
        error={errors.color?.join(" ")}
      />
      <Field
        label="Birth date"
        value={form.birthDate}
        onChangeText={set("birthDate")}
        hint="YYYY-MM-DD. Leave blank if unknown."
        autoCapitalize="none"
        error={errors.birthDate?.join(" ")}
      />
      <Field
        label="Distinguishing marks"
        value={form.distinguishingMarks}
        onChangeText={set("distinguishingMarks")}
        error={errors.distinguishingMarks?.join(" ")}
      />

      <Text style={[styles.label, { marginTop: 12 }]}>Photograph</Text>
      {shownPhotoUri ? (
        <View style={{ borderRadius: 12, overflow: "hidden", marginTop: 8 }}>
          <Image
            accessibilityLabel={`${form.name || "Pet"}, photograph saved on this phone`}
            source={{ uri: shownPhotoUri }}
            style={{ width: "100%", aspectRatio: 4 / 3 }}
            resizeMode="cover"
          />
        </View>
      ) : (
        <Hint>No photograph queued for this animal.</Hint>
      )}
      {photoProblem ? (
        <Banner tone="warn" title="No photograph attached">
          <Text style={styles.bodyText}>{photoProblem}</Text>
        </Banner>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          label={shownPhotoUri ? "Replace photograph" : "Take a photograph"}
          onPress={() => void takePhoto("camera")}
          variant="secondary"
        />
        <Button
          label="Choose from gallery"
          onPress={() => void takePhoto("library")}
          variant="secondary"
        />
        {shownPhotoUri ? (
          <Button
            label="Remove photograph"
            onPress={() => {
              setNewPhoto(null);
              setRemovePhoto(true);
            }}
            variant="secondary"
          />
        ) : null}
      </View>

      <Button label="Save changes" onPress={() => void save()} busy={busy} />
      <Button label="Cancel" variant="secondary" onPress={onCancel} disabled={busy} />
    </Card>
  );
}
