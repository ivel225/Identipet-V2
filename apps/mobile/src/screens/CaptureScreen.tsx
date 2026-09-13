import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import { ownerInputSchema, fieldErrorsFrom } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Field, Hint, useStyles } from "../components/ui";
import { enqueue } from "../outbox";
import { PetCaptureScreen } from "./PetCaptureScreen";

const EMPTY = {
  firstName: "",
  middleName: "",
  lastName: "",
  contactNumber: "",
  email: "",
  addressLine: "",
  barangayId: "",
};

/**
 * Capture a household registration in the field.
 *
 * Validated with the SAME Zod schema the web form and the server use, so a
 * capture that passes here is not going to be rejected later for a reason the
 * device could have caught — which matters when the rejection would arrive
 * hours later, after the person has left the household.
 *
 * The save writes to the local outbox and returns immediately. It does not
 * wait for a network round trip, because there frequently is not one.
 */
export function CaptureScreen({ onCaptured }: { onCaptured: () => void }) {
  const styles = useStyles();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  /*
    The household just captured, and the operation that will create it.

    A visit is one household and its animals, so the flow continues straight
    into recording them rather than returning to a blank form. The animals
    reference this operation id, because the household will not have a server
    id until the queue drains — possibly hours from now.
  */
  const [household, setHousehold] = useState<{ ref: string; name: string } | null>(null);

  function set(key: keyof typeof EMPTY) {
    return (value: string) => {
      setForm((f) => ({ ...f, [key]: value }));
      setSaved(false);
    };
  }

  async function save() {
    const parsed = ownerInputSchema.safeParse(form);

    if (!parsed.success) {
      setErrors(fieldErrorsFrom(parsed.error));
      setSaved(false);
      return;
    }

    setErrors({});
    setBusy(true);
    try {
      const ref = await enqueue({ entity: "owner_draft", payload: parsed.data });
      const name = [parsed.data.firstName, parsed.data.lastName].filter(Boolean).join(" ");
      setForm(EMPTY);
      setSaved(true);
      setHousehold({ ref, name });
      onCaptured();
    } finally {
      setBusy(false);
    }
  }

  if (household) {
    return (
      <PetCaptureScreen
        owner={{ kind: "draft", clientOperationId: household.ref }}
        householdName={household.name}
        onDone={() => {
          setHousehold(null);
          setSaved(false);
          onCaptured();
        }}
      />
    );
  }

  return (
    <View style={{ gap: 16 }}>
      <Card>
        <CardTitle>Register a household</CardTitle>
        <Hint>
          Saved on this device straight away and sent when there is signal. You do not need to be
          online.
        </Hint>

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

        <Button label="Save capture" onPress={save} busy={busy} />

        {saved ? (
          <Banner tone="ok" title="Saved to this device">
            <Text style={styles.bodyText}>
              It will send automatically once you have signal. Check the Queue tab to see it.
            </Text>
          </Banner>
        ) : null}

        <Hint>
          Captures arrive at the office as drafts for veterinary staff to review. Household location
          capture arrives in a later build.
        </Hint>
      </Card>
    </View>
  );
}
