import { useMemo, useState } from "react";
import {
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

// The whole point of the monorepo: these are the SAME rules the web app runs.
// Not a copy, not a re-implementation — the identical module.
import {
  PARSE_FAILURE_MESSAGES,
  ROLE_LABELS,
  TAG_PAYLOAD_PREFIX,
  can,
  capabilitiesFor,
  parseTagPayload,
  type UserRole,
} from "@identipet/domain";

import { theme } from "./src/theme";

const ROLES: UserRole[] = ["administrator", "veterinary_staff", "field_personnel"];

type LookupState =
  { kind: "idle" } | { kind: "invalid"; message: string } | { kind: "valid"; token: string };

export default function App() {
  const [role, setRole] = useState<UserRole>("field_personnel");
  const [code, setCode] = useState("");
  const [lookup, setLookup] = useState<LookupState>({ kind: "idle" });

  const viewer = useMemo(() => ({ role, active: true }), [role]);
  const capabilities = useMemo(() => capabilitiesFor(viewer), [viewer]);

  function check() {
    const trimmed = code.trim();
    if (!trimmed) return;

    const payload = trimmed.startsWith(TAG_PAYLOAD_PREFIX)
      ? trimmed
      : `${TAG_PAYLOAD_PREFIX}${trimmed.toLowerCase()}`;

    const result = parseTagPayload(payload);

    setLookup(
      result.ok
        ? { kind: "valid", token: result.token }
        : { kind: "invalid", message: PARSE_FAILURE_MESSAGES[result.reason] },
    );
  }

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar barStyle="light-content" backgroundColor={theme.color.primary} />

      <View style={styles.header}>
        <Text style={styles.headerTitle}>IdentiPet Field</Text>
        <Text style={styles.headerSub}>City Veterinary Office</Text>
      </View>

      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.banner}>
          <Text style={styles.bannerTitle}>Early build</Text>
          <Text style={styles.bannerText}>
            Tag codes are validated on-device using the shared rules. Resolving a code to a pet
            needs the server, which is not connected yet. NFC tapping requires a development build —
            it cannot work in Expo Go.
          </Text>
        </View>

        {/* ---------------- Tag code check ---------------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Check a tag code</Text>
          <Text style={styles.cardHint}>
            Type the code printed on the collar tag, or scan its QR code.
          </Text>

          <TextInput
            value={code}
            onChangeText={setCode}
            placeholder="32-character tag code"
            placeholderTextColor={theme.color.textSubtle}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
            accessibilityLabel="Tag code"
          />

          <Pressable
            onPress={check}
            disabled={!code.trim()}
            style={({ pressed }) => [
              styles.button,
              !code.trim() && styles.buttonDisabled,
              pressed && styles.buttonPressed,
            ]}
            accessibilityRole="button"
          >
            <Text style={styles.buttonLabel}>Check code</Text>
          </Pressable>

          {lookup.kind === "valid" ? (
            <View style={[styles.result, styles.resultOk]}>
              <Text style={styles.resultTitle}>Valid IdentiPet tag</Text>
              <Text style={styles.resultText}>
                The code is well-formed. It carries no owner, contact or medical information — only
                an opaque token that the server resolves.
              </Text>
              <Text style={styles.token}>{lookup.token}</Text>
            </View>
          ) : null}

          {lookup.kind === "invalid" ? (
            <View style={[styles.result, styles.resultBad]}>
              <Text style={styles.resultTitle}>Not a usable tag code</Text>
              <Text style={styles.resultText}>{lookup.message}</Text>
            </View>
          ) : null}
        </View>

        {/* ---------------- Shared permission matrix ---------------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Signed in as</Text>
          <Text style={styles.cardHint}>
            Development role switcher. Real sign-in is not wired up yet.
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

          <Text style={styles.subheading}>Capabilities</Text>
          {capabilities.length === 0 ? (
            <Text style={styles.cardHint}>
              None by default. Exact household location is earned per household through a valid
              scan, never granted by role.
            </Text>
          ) : (
            capabilities.map((c) => (
              <Text key={c} style={styles.capability}>
                • {c.replace(/_/g, " ")}
              </Text>
            ))
          )}

          <Text style={styles.subheading}>Can view exact household location</Text>
          <Text style={styles.capability}>
            {can(viewer, "view_exact_location") ? "Yes, by capability" : "No — requires a scan"}
          </Text>
        </View>

        <Text style={styles.footnote}>
          Permission rules and tag format come from @identipet/domain, the same package the web app
          uses. Neither app owns its own copy.
        </Text>
      </ScrollView>
    </SafeAreaView>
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
  subheading: {
    fontSize: 12,
    fontWeight: "700",
    color: theme.color.textSubtle,
    textTransform: "uppercase",
    marginTop: theme.space(4),
    marginBottom: theme.space(1),
  },

  input: {
    borderColor: theme.color.borderStrong,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    minHeight: theme.touchTarget,
    paddingHorizontal: theme.space(3),
    marginTop: theme.space(3),
    color: theme.color.text,
    fontFamily: "monospace",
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
  },
  resultOk: { backgroundColor: theme.color.successSoft, borderColor: theme.color.success },
  resultBad: { backgroundColor: theme.color.dangerSoft, borderColor: theme.color.danger },
  resultTitle: { fontWeight: "700", marginBottom: 2, color: theme.color.text },
  resultText: { fontSize: 13, lineHeight: 18, color: theme.color.textMuted },
  token: { fontFamily: "monospace", fontSize: 12, marginTop: 6, color: theme.color.text },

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

  capability: { fontSize: 13, color: theme.color.text, lineHeight: 20 },

  footnote: { fontSize: 12, color: theme.color.textSubtle, lineHeight: 17 },
});
