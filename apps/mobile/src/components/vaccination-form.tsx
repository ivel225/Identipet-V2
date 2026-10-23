import { saveOutcome, timeSave } from "../perf";
import { useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import {
  OTHER_VACCINE,
  proposeNextDueDate,
  vaccinationInputSchema,
  vaccinesFor,
  fieldErrorsFrom,
  type DeviceVaccination,
  type PetSpecies,
} from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Field, Hint, useStyles } from "./ui";
import { Select } from "./select";
import { UNSAVED_INPUT, useUnsavedChanges } from "../unsaved";
import {
  correctVaccinationRecord,
  recordVaccination,
  type RequestIdentity,
  type VaccinationFields,
} from "../api";

const EMPTY: VaccinationFields = {
  vaccineName: "",
  dateAdministered: "",
  nextDueDate: "",
  dose: "",
  manufacturer: "",
  batchLot: "",
  administeredBy: "",
  facility: "",
  notes: "",
};

/**
 * The console's "Add vaccination", on a pet's record — and its "Correct"
 * alongside, because the two are the same nine fields.
 *
 * Same catalogue for the animal's species, same "Other (type the name)", the
 * same proposed next-due date that never overwrites a date somebody typed, and
 * the same schema — checked here for a quick answer and again by the server,
 * which is the one that decides.
 *
 * A correction is not an edit. The original row is archived and a new one
 * written pointing back at it, so the history keeps both: what was recorded,
 * what it was changed to, and why. That is why `correcting` also demands a
 * reason, where adding a vaccination does not — replacing a clinical record is
 * a claim that the original was wrong, and the reason is the only thing that
 * says how.
 */
export function VaccinationForm({
  petId,
  species,
  identity,
  correcting,
  onRecorded,
  onCancel,
}: {
  petId: string;
  species: PetSpecies;
  identity: () => Promise<RequestIdentity>;
  /** The record being corrected, or absent to add a new one. */
  correcting?: DeviceVaccination;
  onRecorded: (message: string) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const catalog = vaccinesFor(species);

  /*
    Correcting opens on the catalogue's "Other", with the recorded name in the
    text field. The alternative is matching the stored name back to a catalogue
    code, which silently rewrites a name somebody typed deliberately — and the
    whole point of a correction is to be exact about what was administered.
  */
  const [choice, setChoice] = useState(correcting ? OTHER_VACCINE : "");
  const [reason, setReason] = useState("");
  const [form, setForm] = useState<VaccinationFields>(() =>
    correcting
      ? {
          vaccineName: correcting.vaccineName,
          dateAdministered: correcting.dateAdministered,
          nextDueDate: correcting.nextDueDate ?? "",
          dose: correcting.dose ?? "",
          manufacturer: correcting.manufacturer ?? "",
          batchLot: correcting.batchLot ?? "",
          administeredBy: correcting.administeredBy ?? "",
          facility: correcting.facility ?? "",
          notes: correcting.notes ?? "",
        }
      : EMPTY,
  );
  const [proposed, setProposed] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /* Anything typed or chosen and not yet saved. */
  const [touched, setTouched] = useState(false);
  useUnsavedChanges(touched ? UNSAVED_INPUT : null);

  const set = (key: keyof VaccinationFields) => (value: string) => {
    setTouched(true);
    setForm((current) => ({ ...current, [key]: value }));
  };

  /* Replace the next-due date only when it is still the one we proposed. */
  function repropose(nextChoice: string, administered: string) {
    if (form.nextDueDate !== proposed) return;
    const vaccine = catalog.find((v) => v.code === nextChoice);
    const value = proposeNextDueDate(administered, vaccine) ?? "";
    setProposed(value);
    setForm((current) => ({ ...current, nextDueDate: value }));
  }

  async function save() {
    const vaccineName =
      choice === OTHER_VACCINE
        ? form.vaccineName
        : (catalog.find((v) => v.code === choice)?.name ?? "");
    const fields = { ...form, vaccineName };

    const parsed = vaccinationInputSchema.safeParse({ ...fields, petId });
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
      type SaveResult =
        | Awaited<ReturnType<typeof recordVaccination>>
        | Awaited<ReturnType<typeof correctVaccinationRecord>>;
      const result = await timeSave<SaveResult>(
        (timing) =>
          correcting
            ? correctVaccinationRecord(
                correcting.id,
                { ...fields, reason },
                { ...identityNow, timing },
              )
            : recordVaccination(petId, fields, { ...identityNow, timing }),
        saveOutcome,
      );

      if (result.kind === "recorded" || result.kind === "saved") {
        onRecorded(result.message);
      } else if (result.kind === "invalid") {
        setErrors(result.fieldErrors);
        setProblem(result.message);
      } else {
        setProblem(result.message);
      }
    } finally {
      setBusy(false);
    }
  }

  const err = (key: string) => errors[key]?.join(" ");

  return (
    <Card>
      <CardTitle>{correcting ? "Correct this vaccination" : "Add vaccination"}</CardTitle>

      {correcting ? (
        <Hint>
          The record below is kept and marked as corrected; what you save becomes the current one.
          Nothing is overwritten.
        </Hint>
      ) : null}

      {problem ? (
        <Banner tone="bad" title={correcting ? "Not corrected" : "Not recorded"}>
          <Text style={styles.bodyText}>{problem}</Text>
        </Banner>
      ) : null}

      <View style={{ marginTop: 12, gap: 6 }}>
        <Text style={styles.label}>Vaccine *</Text>
        <Select
          label="Vaccine"
          value={choice}
          options={[
            { id: "", label: "Select a vaccine" },
            ...catalog.map((v) => ({ id: v.code, label: v.name })),
            { id: OTHER_VACCINE, label: "Other (type the name)" },
          ]}
          onChange={(value) => {
            setTouched(true);
            setChoice(value);
            repropose(value, form.dateAdministered);
          }}
        />
        {choice !== OTHER_VACCINE && err("vaccineName") ? (
          <Text style={styles.error}>{err("vaccineName")}</Text>
        ) : null}
      </View>

      {choice === OTHER_VACCINE ? (
        <Field
          label="Vaccine name"
          value={form.vaccineName}
          onChangeText={set("vaccineName")}
          placeholder="Exactly what was administered"
          error={err("vaccineName")}
        />
      ) : null}

      <Field
        label="Date administered"
        value={form.dateAdministered}
        onChangeText={(value) => {
          set("dateAdministered")(value);
          repropose(choice, value);
        }}
        placeholder="YYYY-MM-DD"
        error={err("dateAdministered")}
      />
      <Field
        label="Next due"
        value={form.nextDueDate}
        onChangeText={set("nextDueDate")}
        placeholder="YYYY-MM-DD"
        hint={
          form.nextDueDate && form.nextDueDate === proposed
            ? "Proposed from the routine schedule."
            : "Leave blank if no booster is scheduled."
        }
        error={err("nextDueDate")}
      />
      <Field label="Dose" value={form.dose} onChangeText={set("dose")} error={err("dose")} />
      <Field
        label="Manufacturer"
        value={form.manufacturer}
        onChangeText={set("manufacturer")}
        error={err("manufacturer")}
      />
      <Field
        label="Batch / lot"
        value={form.batchLot}
        onChangeText={set("batchLot")}
        error={err("batchLot")}
      />
      <Field
        label="Administered by"
        value={form.administeredBy}
        onChangeText={set("administeredBy")}
        error={err("administeredBy")}
      />
      <Field
        label="Facility"
        value={form.facility}
        onChangeText={set("facility")}
        error={err("facility")}
      />
      <Field
        label="Notes"
        value={form.notes}
        onChangeText={set("notes")}
        multiline
        error={err("notes")}
      />

      {correcting ? (
        <Field
          label="Reason for the correction"
          value={reason}
          onChangeText={setReason}
          multiline
          hint="At least 10 characters. This is what explains why the original was wrong."
          error={errors.reason?.join(" ")}
        />
      ) : null}

      <Button
        label={correcting ? "Record correction" : "Add vaccination"}
        onPress={() => void save()}
        busy={busy}
        disabled={correcting ? reason.trim().length < 10 : false}
      />
      <Button label="Cancel" variant="secondary" onPress={onCancel} />
    </Card>
  );
}
