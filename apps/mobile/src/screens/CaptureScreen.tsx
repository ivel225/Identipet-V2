import { useState } from "react";
import { Pressable, View } from "react-native";
import * as Location from "expo-location";
import { Text } from "../components/text";
import {
  accuracyAdvice,
  fieldErrorsFrom,
  ownerInputSchema,
  type UserRole,
} from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Field, Hint, useStyles } from "../components/ui";
import { Select } from "../components/select";
import { fetchBarangayList, fetchSimilarOwners } from "../api";
import type { DeviceSimilarOwner } from "@identipet/domain";
import { CaptureNotSaved, enqueue } from "../outbox";
import { useBrowse, useIdentity } from "../use-register";
import { useTheme } from "../use-theme";
import { useScrollTop } from "../scroll-top";
import { UNSAVED_INPUT, useUnsavedChanges } from "../unsaved";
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
export function CaptureScreen({
  baseUrl,
  role,
  onCaptured,
  onDone,
  onOpenOwner,
}: {
  baseUrl: string;
  role: UserRole;
  /** Something was queued. The shell sends it now rather than at the next poll. */
  onCaptured: () => void;
  /**
   * The visit is over. Says what was saved, for the screen this returns to.
   *
   * This did not exist. The end of the visit reset the flow to a blank
   * household form, so a finished capture looked exactly like one that had not
   * started — and the only way back to the Owners list was the back link.
   */
  onDone: (summary: string) => void;
  /** Leave the capture for a household already in the register. */
  onOpenOwner: (ownerId: string) => void;
}) {
  const styles = useStyles();
  const scrollTop = useScrollTop();
  const theme = useTheme();
  const [form, setForm] = useState(EMPTY);

  /* The console's barangay picker. Needs a connection; skipping it is allowed. */
  const identity = useIdentity(baseUrl, role);
  const barangays = useBrowse(async () => fetchBarangayList(await identity()), [identity]);

  /*
    The console's "Household location (optional)", on the same form.

    Consent first, one foreground reading, and the accuracy shown. The point is
    queued right after the household, against the operation that creates it.
  */
  const [consent, setConsent] = useState(false);
  const [reading, setReading] = useState<{
    longitude: number;
    latitude: number;
    accuracyM: number | null;
  } | null>(null);
  const [locationProblem, setLocationProblem] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  async function takeReading() {
    setLocationProblem(null);
    setLocating(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) {
        setLocationProblem(
          "Location permission was declined. The household can be saved without a point.",
        );
        return;
      }
      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.LocationAccuracy.High,
      });
      setReading({
        longitude: position.coords.longitude,
        latitude: position.coords.latitude,
        accuracyM: position.coords.accuracy,
      });
    } catch {
      setLocationProblem("Could not get a fix. Step outside, wait a moment, and try again.");
    } finally {
      setLocating(false);
    }
  }
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [saved, setSaved] = useState(false);

  /*
    The duplicate warning, as the console gives it.

    Matches for the name being saved, held until the person either opens the
    existing household or says to save anyway. `cleared` is the name they
    said it for, so editing the name asks again.
  */
  const [similar, setSimilar] = useState<DeviceSimilarOwner[] | null>(null);
  const [cleared, setCleared] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** A local save that failed: the form is kept exactly as typed. */
  const [saveProblem, setSaveProblem] = useState<string | null>(null);

  /*
    The household just captured, and the operation that will create it.

    A visit is one household and its animals, so the flow continues straight
    into recording them rather than returning to a blank form. The animals
    reference this operation id, because the household will not have a server
    id until the queue drains — possibly hours from now.
  */
  const [household, setHousehold] = useState<{
    ref: string;
    name: string;
    /** A point was taken on the form, so the visit does not ask again. */
    located: boolean;
  } | null>(null);

  // Unsaved until the household is queued; after that, the animal step reports.
  const typed = Object.values(form).some((value) => value.trim() !== "") || reading !== null;
  useUnsavedChanges(household === null && typed ? UNSAVED_INPUT : null);

  function set(key: keyof typeof EMPTY) {
    return (value: string) => {
      setForm((f) => ({ ...f, [key]: value }));
      setSaved(false);
      // A different name is a different question.
      if (key === "firstName" || key === "lastName") setSimilar(null);
    };
  }

  async function save(anyway = false) {
    const parsed = ownerInputSchema.safeParse(form);

    if (!parsed.success) {
      setErrors(fieldErrorsFrom(parsed.error));
      setSaved(false);
      scrollTop();
      return;
    }

    setErrors({});
    setBusy(true);
    try {
      /*
        Ask the register first, when it can be asked. A failed or slow answer
        is not a reason to refuse the capture — offline is the normal case at
        a gate — so anything but a list of matches lets the save go ahead.
      */
      const nameKey = `${parsed.data.firstName}|${parsed.data.lastName}`.toLowerCase();
      if (!anyway && cleared !== nameKey) {
        const check = await fetchSimilarOwners(
          parsed.data.firstName,
          parsed.data.lastName,
          await identity(),
        );
        if (check.kind === "ok" && check.data.rows.length > 0) {
          setSimilar(check.data.rows);
          scrollTop();
          return;
        }
      }
      setSimilar(null);
      setSaveProblem(null);

      let ref: string;
      try {
        ref = await enqueue({ entity: "owner_draft", payload: parsed.data });
      } catch (error) {
        // Nothing was saved: say so and keep the form for another try.
        setSaved(false);
        setSaveProblem(
          error instanceof CaptureNotSaved
            ? error.message
            : "This phone could not save the capture. Try again.",
        );
        scrollTop();
        return;
      }

      if (reading && consent) {
        await enqueue({
          entity: "household_location",
          ownerClientOperationId: ref,
          payload: {
            longitude: reading.longitude,
            latitude: reading.latitude,
            accuracyM: reading.accuracyM,
            source: "device_gps",
            consentGiven: true,
          },
        }).catch(() => {
          // The household is saved; only its point is not. Record it from the household later.
          setSaveProblem(
            "The household was saved on this phone, but its location could not be. Record the location from the household.",
          );
        });
      }

      const name = [parsed.data.firstName, parsed.data.lastName].filter(Boolean).join(" ");
      const located = Boolean(reading && consent);
      setForm(EMPTY);
      setReading(null);
      setConsent(false);
      setSaved(true);
      setHousehold({ ref, name, located });
      onCaptured();
      // The animal form replaces this one; open it at its top, not at the
      // height of the Save button that was just tapped.
      scrollTop();
    } finally {
      setBusy(false);
    }
  }

  if (household) {
    return (
      <PetCaptureScreen
        baseUrl={baseUrl}
        role={role}
        owner={{ kind: "draft", clientOperationId: household.ref }}
        householdName={household.name}
        askLocation={!household.located}
        onDone={(animals) => {
          onCaptured();
          onDone(
            animals.length > 0
              ? `${household.name} and ${animals.join(", ")} saved.`
              : `${household.name} saved.`,
          );
        }}
      />
    );
  }

  return (
    <View style={{ gap: 16 }}>
      <Card>
        <CardTitle>Household</CardTitle>
        <Hint>Works offline — sent when there is signal.</Hint>

        {similar ? (
          <Banner tone="warn" title="This household may already be registered">
            <Text style={styles.bodyText}>
              {similar.length === 1 ? "A household" : `${similar.length} households`} with a similar
              name {similar.length === 1 ? "is" : "are"} in the register. Open it rather than
              registering it twice — a second record splits its animals between two.
            </Text>
          </Banner>
        ) : null}
        {similar
          ? similar.map((match) => (
              <Button
                key={match.id}
                label={`Open ${match.name}${match.barangayName ? ` · ${match.barangayName}` : ""}${
                  match.exact ? " (same name)" : ""
                }`}
                variant="secondary"
                onPress={() => onOpenOwner(match.id)}
              />
            ))
          : null}
        {similar ? (
          <Button
            label="Not the same — save anyway"
            onPress={() => {
              setCleared(`${form.firstName.trim()}|${form.lastName.trim()}`.toLowerCase());
              void save(true);
            }}
            busy={busy}
          />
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
            options={[
              { id: "", label: barangays.data ? "Choose a barangay" : "No barangay" },
              ...(barangays.data?.rows ?? []).map((b) => ({ id: b.id, label: b.name })),
            ]}
            onChange={set("barangayId")}
          />
          {barangays.problem && !barangays.data ? (
            <Text style={styles.fieldHint}>
              The barangay list needs a connection. You can save without one.
            </Text>
          ) : null}
          {errors.barangayId ? (
            <Text style={styles.error}>{errors.barangayId.join(" ")}</Text>
          ) : null}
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
            <Banner
              tone={accuracyAdvice(reading.accuracyM) ? "warn" : "info"}
              title="Reading taken"
            >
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
        </View>

        <Button label="Save capture" onPress={() => void save()} busy={busy} />

        {saveProblem ? (
          <Banner tone="bad" title="Not saved">
            <Text style={styles.bodyText}>{saveProblem}</Text>
          </Banner>
        ) : null}

        {saved ? (
          <Banner tone="ok" title="Saved on this phone">
            <Text style={styles.bodyText}>
              It will send automatically once you have signal. Check the Queue tab to see it.
            </Text>
          </Banner>
        ) : null}
      </Card>
    </View>
  );
}
