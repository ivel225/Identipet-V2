import { saveOutcome, timeSave } from "../perf";
import { useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import { fieldErrorsFrom, ownerInputSchema, type DeviceOwnerDetail } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Field, Hint, useStyles } from "./ui";
import { Select } from "./select";
import {
  fetchBarangayList,
  updateOwnerRecord,
  type OwnerEditFields,
  type RequestIdentity,
} from "../api";
import { useBrowse } from "../use-register";
import { UNSAVED_INPUT, useUnsavedChanges } from "../unsaved";

/**
 * The console's "Edit" on a household's record.
 *
 * Takes the name in three parts and the address as stored, not the joined
 * strings the record displays: saving a reconstructed "Dela Cruz, Maria L."
 * back into three columns is how a register loses the middle name.
 *
 * Sends the version it opened on. See `EditPetForm`.
 */

function initial(record: DeviceOwnerDetail): OwnerEditFields {
  return {
    firstName: record.firstName,
    middleName: record.middleName ?? "",
    lastName: record.lastName,
    contactNumber: record.contactNumber ?? "",
    email: record.email ?? "",
    addressLine: record.addressLine ?? "",
    barangayId: record.barangayId ?? "",
  };
}

export function EditOwnerForm({
  record,
  identity,
  onSaved,
  onCancel,
}: {
  record: DeviceOwnerDetail;
  identity: () => Promise<RequestIdentity>;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const [form, setForm] = useState(() => initial(record));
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

  /* The console's barangay picker. Needs a connection, as it does there. */
  const barangays = useBrowse(async () => fetchBarangayList(await identity()), [identity]);

  const set = (key: keyof OwnerEditFields) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  const [opened] = useState(() => JSON.stringify(initial(record)));
  useUnsavedChanges(JSON.stringify(form) !== opened ? UNSAVED_INPUT : null);

  async function save() {
    const parsed = ownerInputSchema.safeParse(form);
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
        (timing) => updateOwnerRecord(record.id, form, baseVersion, { ...identityNow, timing }),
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

  const err = (key: keyof OwnerEditFields) => errors[key]?.join(" ");

  return (
    <Card>
      <CardTitle>Edit this household</CardTitle>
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
        label="First name"
        value={form.firstName}
        onChangeText={set("firstName")}
        autoCapitalize="words"
        error={err("firstName")}
      />
      <Field
        label="Middle name"
        value={form.middleName}
        onChangeText={set("middleName")}
        autoCapitalize="words"
        error={err("middleName")}
      />
      <Field
        label="Last name"
        value={form.lastName}
        onChangeText={set("lastName")}
        autoCapitalize="words"
        error={err("lastName")}
      />
      <Field
        label="Contact number"
        value={form.contactNumber}
        onChangeText={set("contactNumber")}
        keyboardType="phone-pad"
        hint="e.g. +63 917 555 0101"
        error={err("contactNumber")}
      />
      <Field
        label="Email"
        value={form.email}
        onChangeText={set("email")}
        keyboardType="email-address"
        autoCapitalize="none"
        error={err("email")}
      />
      <Field
        label="Street address"
        value={form.addressLine}
        onChangeText={set("addressLine")}
        error={err("addressLine")}
      />

      <View style={{ marginTop: 12, gap: 6 }}>
        <Text style={styles.label}>Barangay</Text>
        <Select
          label="Barangay"
          value={form.barangayId}
          options={[
            { id: "", label: "No barangay" },
            /*
              With no connection the list is empty, and a value with no
              matching option renders as "No barangay" — a form that silently
              proposes clearing the barangay. So the record's own barangay is
              always an option, named, whether or not the list arrived.
            */
            ...(barangays.data
              ? barangays.data.rows.map((b) => ({ id: b.id, label: b.name }))
              : record.barangayId
                ? [{ id: record.barangayId, label: record.barangayName ?? "Current barangay" }]
                : []),
          ]}
          onChange={set("barangayId")}
        />
        {barangays.problem && !barangays.data ? (
          <Hint>The barangay list needs a connection. Leave it as it is until there is one.</Hint>
        ) : null}
        {errors.barangayId ? <Text style={styles.error}>{errors.barangayId.join(" ")}</Text> : null}
      </View>

      <Button label="Save changes" onPress={() => void save()} busy={busy} />
      <Button label="Cancel" variant="secondary" onPress={onCancel} disabled={busy} />
    </Card>
  );
}
