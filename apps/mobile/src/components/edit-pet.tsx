import { useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import { fieldErrorsFrom, petInputSchema, type DevicePetDetail } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint, useStyles } from "./ui";
import { updatePetRecord, type PetEditFields, type RequestIdentity } from "../api";

/**
 * The console's "Edit" on an animal's record.
 *
 * Two things make this different from the capture form, and both are about the
 * record already existing. It sends the VERSION it opened on, so two people
 * amending the same animal cannot overwrite each other in silence — the second
 * is told to look again rather than winning by being slower. And it does not
 * offer to move the animal to another household: reassignment is a different
 * decision from correcting a coat colour, it needs the household search to do
 * safely, and a phone screen that quietly reparented an animal would be worse
 * than one that cannot.
 */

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

/** The record's own values, as the form holds them: strings, blanks for nulls. */
function initial(record: DevicePetDetail): PetEditFields {
  return {
    ownerId: record.ownerId,
    name: record.name,
    species: record.species,
    breed: record.breed ?? "",
    sex: record.sex,
    color: record.color ?? "",
    birthDate: record.birthDate ?? "",
    distinguishingMarks: record.markings ?? "",
  };
}

export function EditPetForm({
  record,
  identity,
  onSaved,
  onCancel,
}: {
  record: DevicePetDetail;
  identity: () => Promise<RequestIdentity>;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const [form, setForm] = useState(() => initial(record));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [problem, setProblem] = useState<{ stale: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  function set<K extends keyof PetEditFields>(key: K) {
    return (value: PetEditFields[K]) => setForm((f) => ({ ...f, [key]: value }));
  }

  async function save() {
    const parsed = petInputSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(fieldErrorsFrom(parsed.error));
      return;
    }

    setErrors({});
    setProblem(null);
    setBusy(true);
    try {
      const result = await updatePetRecord(record.id, form, record.version, await identity());

      if (result.kind === "saved") {
        onSaved(result.message);
      } else if (result.kind === "invalid") {
        setErrors(result.fieldErrors);
        setProblem({ stale: false, message: result.message });
      } else {
        setProblem({ stale: result.kind === "conflict", message: result.message });
      }
    } finally {
      setBusy(false);
    }
  }

  const err = (key: keyof PetEditFields) => errors[key]?.join(" ");

  return (
    <Card>
      <CardTitle>Edit {record.name}</CardTitle>
      <Hint>
        Changes are recorded against your name, with what changed. The household stays as it is —
        moving an animal to another household is office work.
      </Hint>

      {problem ? (
        <Banner
          tone={problem.stale ? "warn" : "bad"}
          title={problem.stale ? "Someone else changed this record" : "Not saved"}
        >
          <Text style={styles.bodyText}>{problem.message}</Text>
        </Banner>
      ) : null}

      <Field
        label="Name"
        value={form.name}
        onChangeText={set("name")}
        autoCapitalize="words"
        error={err("name")}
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
        error={err("breed")}
      />
      <Field label="Colour" value={form.color} onChangeText={set("color")} error={err("color")} />
      <Field
        label="Birth date"
        value={form.birthDate}
        onChangeText={set("birthDate")}
        hint="YYYY-MM-DD. Leave blank if the household does not know."
        autoCapitalize="none"
        error={err("birthDate")}
      />
      <Field
        label="Distinguishing marks"
        value={form.distinguishingMarks}
        onChangeText={set("distinguishingMarks")}
        hint="What would identify this animal if its collar were lost."
        error={err("distinguishingMarks")}
      />

      <Button label="Save changes" onPress={() => void save()} busy={busy} />
      <Button label="Cancel" variant="secondary" onPress={onCancel} disabled={busy} />
    </Card>
  );
}
