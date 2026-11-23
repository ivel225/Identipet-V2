import { useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "../components/text";
import * as Location from "expo-location";
import { accuracyAdvice, pinAdvice } from "@identipet/domain";
import { CITY_OUTLINE } from "@identipet/domain/city-outline";
import { Banner, Button, Card, CardTitle, Hint, useStyles } from "../components/ui";
import { enqueue } from "../outbox";
import { locationOwnerFields, type OwnerRef } from "../owner-ref";
import { useTheme } from "../use-theme";

/**
 * Record where a household is, standing at its door, with no signal.
 *
 * Three rules this screen exists to hold:
 *
 *   1. **Consent first.** The household has to agree before anything is read.
 *      The capture button stays disabled until they have, and the server
 *      refuses an operation without it, so this is not the only line of
 *      defence — but it is the one the household actually sees.
 *
 *   2. **One reading, foreground only.** `getCurrentPositionAsync` once, on a
 *      button press. Nothing watches position, nothing runs in the background,
 *      and the app config enables no background permission at all.
 *
 *   3. **The accuracy is shown, not hidden.** A fix good to 2 km is not a
 *      household location. Staff reviewing the registration need to see that
 *      rather than trusting a pin, so the reading is displayed before it is
 *      saved and can be retaken.
 *
 * The point is queued against the OPERATION that creates the household, which
 * has no server id yet — the same mechanism the animals use.
 */
export function LocationCaptureScreen({
  owner,
  householdName,
  onDone,
}: {
  owner: OwnerRef;
  householdName: string;
  onDone: () => void;
}) {
  const styles = useStyles();
  const theme = useTheme();
  const [consent, setConsent] = useState(false);
  const [reading, setReading] = useState<{
    longitude: number;
    latitude: number;
    accuracyM: number | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function takeReading() {
    setProblem(null);
    setBusy(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();

      if (!permission.granted) {
        setProblem(
          permission.canAskAgain
            ? "Location permission was declined. The household can still be registered without a point."
            : "Location permission is turned off for IdentiPet. Enable it in Settings, or register the household without a point.",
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
      setSaved(false);
    } catch {
      // No fix, usually indoors or with the radio still warming up. Not an
      // error worth a stack trace to someone at a doorstep.
      setProblem("Could not get a fix. Step outside, wait a moment, and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!reading || !consent) return;

    setBusy(true);
    setProblem(null);
    try {
      await enqueue({
        entity: "household_location",
        // Both references sit on the operation for a location, unlike a pet.
        ...locationOwnerFields(owner),
        payload: {
          longitude: reading.longitude,
          latitude: reading.latitude,
          accuracyM: reading.accuracyM,
          source: "device_gps",
          consentGiven: true,
        },
      });
      setSaved(true);
    } catch {
      setSaved(false);
      setProblem("This phone could not save the location. Nothing was lost; try again.");
    } finally {
      setBusy(false);
    }
  }

  const poorFixAdvice = accuracyAdvice(reading?.accuracyM);

  /*
    The same check the web form runs, with the same words, and the city half
    only: a household registered in the field has no barangay yet, so there is
    no outline on its record to compare against. A fix that lands outside the
    city is still worth saying out loud at the doorstep, where it can be
    retaken, rather than at the office a week later.
  */
  const placeAdvice = reading
    ? pinAdvice({
        longitude: reading.longitude,
        latitude: reading.latitude,
        accuracyM: reading.accuracyM,
        city: CITY_OUTLINE,
        barangay: null,
      })
    : null;

  return (
    <View style={{ gap: 16 }}>
      <Card>
        <CardTitle>Where is this household?</CardTitle>
        <Hint>Optional. {householdName}</Hint>

        <Pressable
          onPress={() => setConsent((c) => !c)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: consent }}
          accessibilityLabel="The household agreed to their location being recorded"
          style={{ flexDirection: "row", gap: 12, paddingVertical: 12 }}
        >
          <View
            style={{
              width: 24,
              height: 24,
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

        {problem ? (
          <Banner tone="warn" title="No location recorded">
            <Text style={styles.bodyText}>{problem}</Text>
          </Banner>
        ) : null}

        {reading ? (
          <Banner
            tone={poorFixAdvice ? "warn" : "info"}
            title={poorFixAdvice ? "That fix is imprecise" : "Reading taken"}
          >
            <Text style={styles.bodyText}>
              {reading.longitude.toFixed(6)}, {reading.latitude.toFixed(6)}
              {reading.accuracyM != null ? ` · ±${Math.round(reading.accuracyM)} m` : ""}
            </Text>
            {poorFixAdvice ? <Text style={styles.bodyText}>{poorFixAdvice}</Text> : null}
          </Banner>
        ) : null}

        {placeAdvice ? (
          <Banner tone="warn" title="That point is outside the city">
            <Text style={styles.bodyText}>{placeAdvice}</Text>
          </Banner>
        ) : null}

        {saved ? (
          <Banner tone="ok" title="Location saved to this device">
            <Text style={styles.bodyText}>
              It sends with the household registration. The office confirms the point before it
              counts as verified.
            </Text>
          </Banner>
        ) : null}

        <Button
          label={reading ? "Take the reading again" : "Use my current location"}
          onPress={takeReading}
          busy={busy}
          disabled={!consent}
        />
        <Button
          label="Save location"
          onPress={save}
          busy={busy}
          disabled={!reading || !consent || saved}
        />
        <Button label={saved ? "Finish" : "Skip and finish"} onPress={onDone} variant="secondary" />

        {!consent ? (
          <Hint>
            Ask the household first. Nothing is read from the phone until that box is ticked.
          </Hint>
        ) : null}
      </Card>
    </View>
  );
}
