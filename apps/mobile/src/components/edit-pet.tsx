import { saveOutcome, timeSave } from "../perf";
import { useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import {
  fieldErrorsFrom,
  isPetSexChoice,
  petInputSchema,
  type DeviceBrowsePage,
  type DeviceOwnerSummary,
  type DevicePetDetail,
} from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint, List, ListRow, useStyles } from "./ui";
import { fetchOwners, updatePetRecord, type PetEditFields, type RequestIdentity } from "../api";
import { UNSAVED_INPUT, useUnsavedChanges } from "../unsaved";
import { useBrowse, useDebounced } from "../use-register";
import { PET_SEX_OPTIONS } from "../pet-sex";

/**
 * The console's "Edit" on an animal's record.
 *
 * Two things make this different from the capture form, and both are about the
 * record already existing. It sends the VERSION it opened on, so two people
 * amending the same animal cannot overwrite each other in silence — the second
 * is told to look again rather than winning by being slower.
 *
 * Moving the animal to another household is here too, as it is on the
 * console's form — but behind its own step, with a search, rather than as one
 * more field. Reassignment is a different decision from correcting a coat
 * colour: it changes which household is contacted about the animal. So it is
 * chosen deliberately, named in a sentence before saving, and recorded in the
 * audit trail like every other change. The database refuses a move into an
 * archived household, and the search only offers live ones.
 */

const SPECIES = [
  { value: "dog", label: "Dog" },
  { value: "cat", label: "Cat" },
  { value: "other", label: "Other" },
] as const;

/**
 * The record's own values, as the form holds them: strings, blanks for nulls.
 * A sex that is not Male or Female (an old "Not recorded" pet) starts blank, so
 * saving needs a choice.
 */
function initial(record: DevicePetDetail): PetEditFields {
  return {
    ownerId: record.ownerId,
    name: record.name,
    species: record.species,
    breed: record.breed ?? "",
    sex: isPetSexChoice(record.sex) ? record.sex : "",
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

  /* Choosing a different household. */
  const [moving, setMoving] = useState(false);
  const [household, setHousehold] = useState({ id: record.ownerId, name: record.ownerName });
  const [query, setQuery] = useState("");
  const settled = useDebounced(query);
  const owners = useBrowse<DeviceBrowsePage<DeviceOwnerSummary> | null>(
    async () =>
      moving && settled.trim().length >= 2
        ? fetchOwners({ q: settled.trim() }, await identity())
        : { kind: "ok" as const, data: null },
    [identity, moving, settled],
  );
  /*
    The version this form OPENED on, captured once.

    The record now reloads on its own — when a sync lands, or somebody pulls to
    refresh — and reading `record.version` at save time would pick up a newer
    version that arrived mid-edit. The save would then sail past the check
    meant to stop it, overwriting a change this person never saw.
  */
  const [baseVersion] = useState(record.version);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [problem, setProblem] = useState<{ stale: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  function set<K extends keyof PetEditFields>(key: K) {
    return (value: PetEditFields[K]) => setForm((f) => ({ ...f, [key]: value }));
  }

  const [opened] = useState(() => JSON.stringify(initial(record)));
  useUnsavedChanges(
    JSON.stringify(form) !== opened || household.id !== record.ownerId ? UNSAVED_INPUT : null,
  );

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
      const identityNow = await identity();
      // Timed as a save, for performance timing.
      const result = await timeSave(
        (timing) => updatePetRecord(record.id, form, baseVersion, { ...identityNow, timing }),
        saveOutcome,
      );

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
      <Hint>Changes are recorded against your name, with what changed.</Hint>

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
      {record.sex === "unknown" && form.sex === "" ? (
        <Hint>Not recorded yet. Choose Male or Female.</Hint>
      ) : null}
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
      {err("sex") ? <Text style={styles.error}>{err("sex")}</Text> : null}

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

      <Text style={styles.label}>Household</Text>
      {household.id !== record.ownerId ? (
        <Banner tone="warn" title={`Moving to ${household.name}`}>
          <Text style={styles.bodyText}>
            {record.name} will belong to {household.name} instead of {record.ownerName}. That
            household is the one contacted about this animal from now on.
          </Text>
        </Banner>
      ) : (
        <Hint>{record.ownerName}</Hint>
      )}

      {moving ? (
        <>
          <Field
            label="Find the new household"
            value={query}
            onChangeText={setQuery}
            placeholder="Name or address"
            autoCapitalize="none"
          />
          {owners.problem ? <Hint>{owners.problem.message}</Hint> : null}
          {owners.data && owners.data.rows.length === 0 ? (
            <Hint>No household matches that.</Hint>
          ) : null}
          {owners.data && owners.data.rows.length > 0 ? (
            <List>
              {owners.data.rows
                .filter((owner) => owner.id !== household.id)
                .slice(0, 8)
                .map((owner, index) => (
                  <ListRow
                    key={owner.id}
                    first={index === 0}
                    icon="owners"
                    title={owner.name}
                    meta={owner.address ?? undefined}
                    onPress={() => {
                      setHousehold({ id: owner.id, name: owner.name });
                      setForm((f) => ({ ...f, ownerId: owner.id }));
                      setMoving(false);
                      setQuery("");
                    }}
                  />
                ))}
            </List>
          ) : null}
          <Button
            label="Keep the current household"
            variant="secondary"
            onPress={() => {
              setMoving(false);
              setQuery("");
            }}
          />
        </>
      ) : (
        <Button
          label={
            household.id !== record.ownerId
              ? "Choose a different household"
              : "Move to another household"
          }
          variant="secondary"
          onPress={() => setMoving(true)}
        />
      )}
      {household.id !== record.ownerId ? (
        <Button
          label={`Keep ${record.ownerName}`}
          variant="secondary"
          onPress={() => {
            setHousehold({ id: record.ownerId, name: record.ownerName });
            setForm((f) => ({ ...f, ownerId: record.ownerId }));
          }}
        />
      ) : null}

      <Button label="Save changes" onPress={() => void save()} busy={busy} />
      <Button label="Cancel" variant="secondary" onPress={onCancel} disabled={busy} />
    </Card>
  );
}
