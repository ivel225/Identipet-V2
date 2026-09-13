import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import { fieldErrorsFrom, petInputSchema } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint, useStyles } from "../components/ui";
import { enqueue } from "../outbox";
import { petOwnerFields, type OwnerRef } from "../owner-ref";
import { capturePhoto, enqueuePhoto, type CaptureResult } from "../photos";
import { LocationCaptureScreen } from "./LocationCaptureScreen";

/**
 * The form's own shape.
 *
 * Written out rather than inferred with `as const`, which narrows `species` to
 * the literal "dog" and makes every other option unassignable. Text inputs hold
 * strings; the schema turns blanks into nulls at the boundary.
 */
interface PetFields {
  name: string;
  species: "dog" | "cat" | "other";
  breed: string;
  sex: "male" | "female" | "unknown";
  color: string;
  birthDate: string;
  distinguishingMarks: string;
}

const EMPTY: PetFields = {
  name: "",
  species: "dog",
  breed: "",
  sex: "unknown",
  color: "",
  birthDate: "",
  distinguishingMarks: "",
};

const SPECIES = [
  { value: "dog", label: "Dog" },
  { value: "cat", label: "Cat" },
  { value: "other", label: "Other" },
] as const;

const SEX = [
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "unknown", label: "Unknown" },
] as const;

/**
 * Record an animal against a household captured moments ago, with no signal.
 *
 * The household has no server id yet — it gets one when the sync response
 * arrives, which may be hours later. So the animal references the OPERATION
 * that creates the household (`ownerClientOperationId`) rather than an id that
 * does not exist. The server resolves that reference against the same ledger
 * that makes replays idempotent, so this works whether the household is sent
 * in the same batch or days earlier.
 *
 * Before this existed, field staff could register a household offline and none
 * of its animals — which is the whole situation offline mode is for.
 *
 * The animal is validated against the SAME schema the web form and the server
 * use, minus `ownerId`: there is no owner id to validate yet, and inventing a
 * placeholder to satisfy the schema would put a fabricated uuid on the wire.
 */
const petFieldsSchema = petInputSchema.omit({ ownerId: true });

export function PetCaptureScreen({
  owner,
  householdName,
  onDone,
}: {
  /**
   * The household this animal belongs to — either one captured moments ago
   * and not yet sent, or one already in the register. See `OwnerRef`.
   */
  owner: OwnerRef;
  householdName: string;
  onDone: () => void;
}) {
  const styles = useStyles();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);

  /*
    A visit runs household, then its animals, then where it is. Location comes
    last on purpose: it is the only optional step, and asking for it before the
    records exist would put a permission prompt in front of the work.
  */
  const [atLocation, setAtLocation] = useState(false);

  /*
    A photograph for the animal currently being entered.

    Held here until the animal is saved, because it is queued against that
    animal's operation id — which does not exist until enqueue() mints it.
  */
  const [photo, setPhoto] = useState<CaptureResult | null>(null);
  const [photoProblem, setPhotoProblem] = useState<string | null>(null);

  function set<K extends keyof PetFields>(key: K) {
    return (value: PetFields[K]) => setForm((f) => ({ ...f, [key]: value }));
  }

  async function takePhoto(source: "camera" | "library") {
    setPhotoProblem(null);
    const result = await capturePhoto(source);

    if (result.ok) {
      setPhoto(result);
      return;
    }
    // Cancelling is not a problem worth reporting; declining a permission or
    // handing over an unreadable file is.
    if (!("cancelled" in result)) setPhotoProblem(result.reason);
  }

  async function save() {
    const parsed = petFieldsSchema.safeParse(form);

    if (!parsed.success) {
      setErrors(fieldErrorsFrom(parsed.error));
      return;
    }

    setErrors({});
    setBusy(true);
    try {
      /*
        The owner reference is spread rather than named, because where it goes
        depends on which kind it is: an id belongs inside the payload and an
        operation reference beside it. `syncOperationSchema` refuses an
        operation carrying both, or neither.
      */
      const { ownerId, ownerClientOperationId } = petOwnerFields(owner);

      const petRef = await enqueue({
        entity: "pet_draft",
        ...(ownerClientOperationId ? { ownerClientOperationId } : {}),
        payload: ownerId ? { ...parsed.data, ownerId } : parsed.data,
      });

      // The picture is keyed to the operation that creates the animal. It
      // uploads once that animal has a server id, which is the same
      // wait-for-the-record shape the animal itself uses for its household.
      if (photo) {
        await enqueuePhoto({
          petClientOperationId: petRef,
          fileUri: photo.fileUri,
          byteLength: photo.byteLength,
        });
      }

      setSaved((names) => [...names, parsed.data.name]);
      setForm(EMPTY);
      setPhoto(null);
      setPhotoProblem(null);
    } finally {
      setBusy(false);
    }
  }

  if (atLocation) {
    return <LocationCaptureScreen owner={owner} householdName={householdName} onDone={onDone} />;
  }

  return (
    <View style={{ gap: 16 }}>
      <Card>
        <CardTitle>Animals in this household</CardTitle>
        <Hint>
          {owner.kind === "registered"
            ? `Registering an animal to ${householdName}. It is saved on this phone and sent to the office with everything else in the queue.`
            : `${householdName} was saved to this device. Add its animals now — they are linked to that household even though neither has reached the office yet.`}
        </Hint>

        {saved.length > 0 ? (
          <Banner tone="ok" title={`${saved.length} animal${saved.length === 1 ? "" : "s"} saved`}>
            <Text style={styles.bodyText}>{saved.join(", ")}</Text>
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
              key={option.value}
              label={option.label}
              active={form.species === option.value}
              onPress={() => set("species")(option.value)}
            />
          ))}
        </View>

        <Text style={styles.label}>Sex</Text>
        <View
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
          accessibilityRole="radiogroup"
        >
          {SEX.map((option) => (
            <Chip
              key={option.value}
              label={option.label}
              active={form.sex === option.value}
              onPress={() => set("sex")(option.value)}
            />
          ))}
        </View>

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
          hint="YYYY-MM-DD. Leave blank if the household does not know."
          autoCapitalize="none"
          error={errors.birthDate?.join(" ")}
        />
        <Field
          label="Distinguishing marks"
          value={form.distinguishingMarks}
          onChangeText={set("distinguishingMarks")}
          hint="What would identify this animal if its collar were lost."
          error={errors.distinguishingMarks?.join(" ")}
        />

        {photo ? (
          <Banner tone="ok" title="Photograph ready">
            <Text style={styles.bodyText}>
              {photo.strippedSegments > 0
                ? `${photo.strippedSegments} metadata section${photo.strippedSegments === 1 ? "" : "s"} removed on this phone, including any location the camera recorded.`
                : "The picture carried no embedded metadata."}
            </Text>
          </Banner>
        ) : null}

        {photoProblem ? (
          <Banner tone="warn" title="No photograph attached">
            <Text style={styles.bodyText}>{photoProblem}</Text>
          </Banner>
        ) : null}

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            label={photo ? "Retake photograph" : "Take a photograph"}
            onPress={() => void takePhoto("camera")}
            variant="secondary"
          />
          <Button
            label="Choose from gallery"
            onPress={() => void takePhoto("library")}
            variant="secondary"
          />
        </View>

        <Button label="Save animal" onPress={save} busy={busy} />
        <Button
          label="Next: where is this household?"
          onPress={() => setAtLocation(true)}
          variant="secondary"
        />
      </Card>
    </View>
  );
}
