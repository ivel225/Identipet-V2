import { useState } from "react";
import { Text, View } from "react-native";
import { fieldErrorsFrom, petInputSchema } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint, styles } from "../components/ui";
import { enqueue } from "../outbox";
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
  ownerClientOperationId,
  householdName,
  onDone,
}: {
  /** The operation that creates the household this animal belongs to. */
  ownerClientOperationId: string;
  householdName: string;
  onDone: () => void;
}) {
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

  function set<K extends keyof PetFields>(key: K) {
    return (value: PetFields[K]) => setForm((f) => ({ ...f, [key]: value }));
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
      await enqueue({
        entity: "pet_draft",
        ownerClientOperationId,
        payload: parsed.data,
      });
      setSaved((names) => [...names, parsed.data.name]);
      setForm(EMPTY);
    } finally {
      setBusy(false);
    }
  }

  if (atLocation) {
    return (
      <LocationCaptureScreen
        ownerClientOperationId={ownerClientOperationId}
        householdName={householdName}
        onDone={onDone}
      />
    );
  }

  return (
    <View style={{ gap: 16 }}>
      <Card>
        <CardTitle>Animals in this household</CardTitle>
        <Hint>
          {householdName} was saved to this device. Add its animals now — they are linked to that
          household even though neither has reached the office yet.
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

        <Button label="Save animal" onPress={save} busy={busy} />
        <Button
          label="Next: where is this household?"
          onPress={() => setAtLocation(true)}
          variant="secondary"
        />

        <Hint>
          Animals arrive at the office as drafts, alongside their household, for veterinary staff to
          review.
        </Hint>
      </Card>
    </View>
  );
}
