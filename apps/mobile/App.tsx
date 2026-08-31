import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

// The same rules the web app runs — not a copy.
import { ROLE_LABELS, STANDING_LABELS, type UserRole } from "@identipet/domain";

import { DEFAULT_API_URL, resolveTag, type ScanRequestOutcome } from "./src/api";
import { theme } from "./src/theme";

const ROLES: UserRole[] = ["administrator", "veterinary_staff", "field_personnel"];

export default function App() {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_API_URL);
  const [role, setRole] = useState<UserRole>("field_personnel");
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
    <SafeAreaView style={styles.screen}>
      <StatusBar barStyle="light-content" backgroundColor={theme.color.primary} />

      <View style={styles.header}>
        <Text style={styles.headerTitle}>IdentiPet Field</Text>
        <Text style={styles.headerSub}>City Veterinary Office</Text>
      </View>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.banner}>
          <Text style={styles.bannerTitle}>Early build</Text>
          <Text style={styles.bannerText}>
            Tag codes resolve against the running web server. NFC tapping needs a development build
            and cannot work in Expo Go, so enter the code printed on the tag for now.
          </Text>
        </View>

        {/* ---------------- Scan ---------------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Identify a pet</Text>
          <Text style={styles.cardHint}>Enter the code on the collar tag, or scan its QR.</Text>

          <TextInput
            value={code}
            onChangeText={setCode}
            placeholder="32-character tag code"
            placeholderTextColor={theme.color.textSubtle}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
            accessibilityLabel="Tag code"
            onSubmitEditing={lookUp}
            returnKeyType="search"
          />

          <Pressable
            onPress={lookUp}
            disabled={!code.trim() || busy}
            style={({ pressed }) => [
              styles.button,
              (!code.trim() || busy) && styles.buttonDisabled,
              pressed && styles.buttonPressed,
            ]}
            accessibilityRole="button"
          >
            {busy ? (
              <ActivityIndicator color={theme.color.primaryFg} />
            ) : (
              <Text style={styles.buttonLabel}>Look up</Text>
            )}
          </Pressable>

          <Outcome outcome={outcome} />
        </View>

        {/* ---------------- Connection ---------------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Server</Text>
          <Text style={styles.cardHint}>
            A phone cannot reach your laptop on localhost. Use the laptop&rsquo;s address on this
            Wi-Fi network, e.g. http://192.168.1.20:3000
          </Text>
          <TextInput
            value={baseUrl}
            onChangeText={setBaseUrl}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            style={styles.input}
            accessibilityLabel="Server address"
          />
        </View>

        {/* ---------------- Role ---------------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Signed in as</Text>
          <Text style={styles.cardHint}>
            Development role switcher. Real sign-in is not wired up yet — this only changes which
            fields the server is willing to return.
          </Text>

          <View style={styles.roleRow}>
            {ROLES.map((r) => {
              const active = r === role;
              return (
                <Pressable
                  key={r}
                  onPress={() => setRole(r)}
                  style={[styles.chip, active && styles.chipActive]}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.chipLabel, active && styles.chipLabelActive]}>
                    {ROLE_LABELS[r]}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <Text style={styles.footnote}>
          Resolution runs on the server through the same code path the web app uses. Owner contact
          details are omitted from the response entirely for Field Personnel — not sent and hidden.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function Outcome({ outcome }: { outcome: ScanRequestOutcome | null }) {
  if (!outcome) return null;

  if (outcome.kind === "offline") {
    return (
      <Result tone="warn" title="Cannot reach the server">
        <Text style={styles.resultText}>{outcome.message}</Text>
      </Result>
    );
  }

  if (outcome.kind === "server_error") {
    return (
      <Result tone="bad" title="Server error">
        <Text style={styles.resultText}>{outcome.message}</Text>
      </Result>
    );
  }

  const r = outcome.resolution;

  switch (r.result) {
    case "known":
      return (
        <Result tone="ok" title={r.pet.name}>
          <Text style={styles.resultText}>
            {[r.pet.species, r.pet.breed, r.pet.color].filter(Boolean).join(" · ")}
          </Text>
          <Text style={styles.badge}>
            Vaccination: {STANDING_LABELS[r.pet.vaccinationStanding]}
          </Text>
          {r.pet.distinguishingMarks ? (
            <Text style={styles.resultText}>Markings: {r.pet.distinguishingMarks}</Text>
          ) : null}

          {r.pet.owner ? (
            <View style={styles.ownerBlock}>
              <Text style={styles.ownerName}>{r.pet.owner.fullName}</Text>
              <Text style={styles.resultText}>
                {[r.pet.owner.contactNumber, r.pet.owner.barangayName].filter(Boolean).join(" · ")}
              </Text>
            </View>
          ) : (
            <Text style={styles.ownerNote}>
              Owner contact details are not included for your role.
            </Text>
          )}
        </Result>
      );

    case "unknown":
      return (
        <Result tone="warn" title="Tag not recognised">
          <Text style={styles.resultText}>
            This tag is readable but is not registered in IdentiPet.
          </Text>
        </Result>
      );

    case "inactive":
      return (
        <Result tone="warn" title="Tag is no longer active">
          <Text style={styles.resultText}>{r.detail}</Text>
        </Result>
      );

    case "malformed":
      return (
        <Result tone="bad" title="Unreadable tag">
          <Text style={styles.resultText}>{r.detail}</Text>
        </Result>
      );

    case "unauthorized":
      return (
        <Result tone="bad" title="Not permitted">
          <Text style={styles.resultText}>Your account is not permitted to resolve tags.</Text>
        </Result>
      );

    case "rate_limited":
      return (
        <Result tone="bad" title="Too many scans">
          <Text style={styles.resultText}>Wait {r.retryAfterSeconds} seconds and try again.</Text>
        </Result>
      );
  }
}

function Result({
  tone,
  title,
  children,
}: {
  tone: "ok" | "warn" | "bad";
  title: string;
  children: React.ReactNode;
}) {
  const toneStyle =
    tone === "ok" ? styles.resultOk : tone === "warn" ? styles.resultWarn : styles.resultBad;

  return (
    <View style={[styles.result, toneStyle]} accessibilityLiveRegion="polite">
      <Text style={styles.resultTitle}>{title}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.color.surface },

  header: {
    backgroundColor: theme.color.primary,
    paddingHorizontal: theme.space(4),
    paddingVertical: theme.space(3),
  },
  headerTitle: { color: theme.color.primaryFg, fontSize: 18, fontWeight: "700" },
  headerSub: { color: theme.color.primarySoft, fontSize: 12, marginTop: 2 },

  body: { padding: theme.space(4), gap: theme.space(4), paddingBottom: theme.space(12) },

  banner: {
    backgroundColor: theme.color.warningSoft,
    borderColor: theme.color.warning,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    padding: theme.space(3),
  },
  bannerTitle: { color: theme.color.warning, fontWeight: "700", marginBottom: 2 },
  bannerText: { color: theme.color.warning, fontSize: 13, lineHeight: 18 },

  card: {
    backgroundColor: theme.color.surfaceRaised,
    borderColor: theme.color.border,
    borderWidth: 1,
    borderRadius: theme.radius.lg,
    padding: theme.space(4),
  },
  cardTitle: { fontSize: 15, fontWeight: "700", color: theme.color.text },
  cardHint: { fontSize: 13, color: theme.color.textMuted, marginTop: 4, lineHeight: 18 },

  input: {
    borderColor: theme.color.borderStrong,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    minHeight: theme.touchTarget,
    paddingHorizontal: theme.space(3),
    marginTop: theme.space(3),
    color: theme.color.text,
  },

  button: {
    backgroundColor: theme.color.primary,
    borderRadius: theme.radius.md,
    minHeight: theme.touchTarget,
    alignItems: "center",
    justifyContent: "center",
    marginTop: theme.space(3),
  },
  buttonDisabled: { opacity: 0.5 },
  buttonPressed: { opacity: 0.85 },
  buttonLabel: { color: theme.color.primaryFg, fontWeight: "600" },

  result: {
    marginTop: theme.space(4),
    borderRadius: theme.radius.md,
    borderWidth: 1,
    padding: theme.space(3),
    gap: 4,
  },
  resultOk: { backgroundColor: theme.color.successSoft, borderColor: theme.color.success },
  resultWarn: { backgroundColor: theme.color.warningSoft, borderColor: theme.color.warning },
  resultBad: { backgroundColor: theme.color.dangerSoft, borderColor: theme.color.danger },
  resultTitle: { fontWeight: "700", fontSize: 16, color: theme.color.text },
  resultText: { fontSize: 13, lineHeight: 19, color: theme.color.textMuted },
  badge: { fontSize: 13, fontWeight: "600", color: theme.color.text },

  ownerBlock: {
    marginTop: theme.space(2),
    paddingTop: theme.space(2),
    borderTopWidth: 1,
    borderTopColor: theme.color.border,
  },
  ownerName: { fontWeight: "600", color: theme.color.text },
  ownerNote: {
    marginTop: theme.space(2),
    paddingTop: theme.space(2),
    borderTopWidth: 1,
    borderTopColor: theme.color.border,
    fontSize: 12,
    color: theme.color.textSubtle,
  },

  roleRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.space(2),
    marginTop: theme.space(3),
  },
  chip: {
    borderColor: theme.color.borderStrong,
    borderWidth: 1,
    borderRadius: 999,
    minHeight: theme.touchTarget,
    justifyContent: "center",
    paddingHorizontal: theme.space(3),
  },
  chipActive: { backgroundColor: theme.color.primary, borderColor: theme.color.primary },
  chipLabel: { fontSize: 13, color: theme.color.textMuted },
  chipLabelActive: { color: theme.color.primaryFg, fontWeight: "600" },

  footnote: { fontSize: 12, color: theme.color.textSubtle, lineHeight: 17 },
});
