import { useState } from "react";
import { Text, View } from "react-native";
import { STANDING_LABELS, type UserRole } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Field, Hint, styles } from "../components/ui";
import { resolveTag, type ScanRequestOutcome } from "../api";
import { theme } from "../theme";

export function ScanScreen({ baseUrl, role }: { baseUrl: string; role: UserRole }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ScanRequestOutcome | null>(null);

  async function lookUp() {
    if (!code.trim() || busy) return;
    setBusy(true);
    setOutcome(null);
    try {
      setOutcome(await resolveTag(code, { baseUrl, role }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 16 }}>
      <Card>
        <CardTitle>Identify a pet</CardTitle>
        <Hint>
          Enter the code printed on the collar tag, or scan its QR. NFC tapping needs a development
          build and cannot work in Expo Go.
        </Hint>

        <Field
          label="Tag code"
          value={code}
          onChangeText={setCode}
          placeholder="32-character tag code"
          autoCapitalize="none"
        />

        <Button label="Look up" onPress={lookUp} busy={busy} disabled={!code.trim()} />

        <Outcome outcome={outcome} />
      </Card>
    </View>
  );
}

function Outcome({ outcome }: { outcome: ScanRequestOutcome | null }) {
  if (!outcome) return null;

  if (outcome.kind === "offline") {
    return (
      <Banner tone="warn" title="Cannot reach the server">
        <Text style={styles.bodyText}>{outcome.message}</Text>
      </Banner>
    );
  }

  if (outcome.kind === "server_error") {
    return (
      <Banner tone="bad" title="Server error">
        <Text style={styles.bodyText}>{outcome.message}</Text>
      </Banner>
    );
  }

  const r = outcome.resolution;

  switch (r.result) {
    case "known":
      return (
        <Banner tone="ok" title={r.pet.name}>
          <Text style={styles.bodyText}>
            {[r.pet.species, r.pet.breed, r.pet.color].filter(Boolean).join(" · ")}
          </Text>
          <Text style={{ fontWeight: "600", color: theme.color.text }}>
            Vaccination: {STANDING_LABELS[r.pet.vaccinationStanding]}
          </Text>
          {r.pet.distinguishingMarks ? (
            <Text style={styles.bodyText}>Markings: {r.pet.distinguishingMarks}</Text>
          ) : null}

          {r.pet.owner ? (
            <View style={{ marginTop: 8 }}>
              <Text style={{ fontWeight: "600", color: theme.color.text }}>
                {r.pet.owner.fullName}
              </Text>
              <Text style={styles.bodyText}>
                {[r.pet.owner.contactNumber, r.pet.owner.barangayName].filter(Boolean).join(" · ")}
              </Text>
            </View>
          ) : (
            <Text style={{ fontSize: 12, color: theme.color.textSubtle, marginTop: 8 }}>
              Owner contact details are not included for your role.
            </Text>
          )}
        </Banner>
      );

    case "unknown":
      return (
        <Banner tone="warn" title="Tag not recognised">
          <Text style={styles.bodyText}>
            This tag is readable but is not registered in IdentiPet.
          </Text>
        </Banner>
      );

    case "inactive":
      return (
        <Banner tone="warn" title="Tag is no longer active">
          <Text style={styles.bodyText}>{r.detail}</Text>
        </Banner>
      );

    case "malformed":
      return (
        <Banner tone="bad" title="Unreadable tag">
          <Text style={styles.bodyText}>{r.detail}</Text>
        </Banner>
      );

    case "unauthorized":
      return (
        <Banner tone="bad" title="Not permitted">
          <Text style={styles.bodyText}>Your account is not permitted to resolve tags.</Text>
        </Banner>
      );

    case "rate_limited":
      return (
        <Banner tone="bad" title="Too many scans">
          <Text style={styles.bodyText}>Wait {r.retryAfterSeconds} seconds and try again.</Text>
        </Banner>
      );
  }
}
