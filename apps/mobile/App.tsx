import { useMemo, useState } from "react";
import { Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from "react-native";
/*
  Insets from the platform, rather than guessed.

  react-native's own SafeAreaView is deprecated AND applies insets on iOS only
  — on Android it renders as a plain View, which is why the header sat on top
  of the clock and the signal icons on a real phone. This package reports the
  real insets on both, including the gesture bar at the foot of the screen that
  the tab bar was ignoring.
*/
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ROLE_LABELS, type UserRole } from "@identipet/domain";

import { Card, CardTitle, Chip, Field, Hint, SectionLabel } from "./src/components/ui";
import { THEME_CHOICES } from "./src/theme-choice";
import { CaptureScreen } from "./src/screens/CaptureScreen";
import { QueueScreen } from "./src/screens/QueueScreen";
import { ScanScreen } from "./src/screens/ScanScreen";
import { DEFAULT_API_URL } from "./src/api";
import { STATUS_TEXT, useOutbox } from "./src/useOutbox";
import { ThemeProvider, useTheme, useThemeChoice } from "./src/use-theme";
import { SessionProvider, useSession } from "./src/use-session";
import { SignInCard } from "./src/components/sign-in";
import type { Theme } from "./src/theme";

const ROLES: UserRole[] = ["administrator", "veterinary_staff", "field_personnel"];

type Tab = "scan" | "capture" | "queue" | "settings";

const TABS: { id: Tab; label: string }[] = [
  { id: "scan", label: "Scan" },
  { id: "capture", label: "Capture" },
  { id: "queue", label: "Queue" },
  { id: "settings", label: "Settings" },
];

/**
 * Light / Dark / System.
 *
 * `System` is one of the three, not the absence of the other two: following
 * the phone is the behaviour anybody gets who never opens this screen, and a
 * two-state toggle would take it away permanently the first time somebody
 * pressed either button.
 *
 * The chips are radios rather than a switch for the same reason — a switch has
 * two positions and this has three, and dressing a three-way choice as a
 * two-way one is how "System" ends up unreachable.
 */
function AppearanceCard() {
  const { choice, setChoice } = useThemeChoice();
  const theme = useTheme();

  return (
    <Card>
      <CardTitle>Appearance</CardTitle>
      <Hint>
        System follows your phone&apos;s own light or dark setting, which is what this app does
        until you choose otherwise.
      </Hint>

      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Colour theme"
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: theme.space(2),
          marginTop: theme.space(3),
        }}
      >
        {THEME_CHOICES.map(({ value, label }) => (
          <Chip
            key={value}
            label={label}
            active={choice === value}
            onPress={() => setChoice(value)}
          />
        ))}
      </View>
    </Card>
  );
}

function FieldApp() {
  const theme = useTheme();
  /*
    Rebuilt only when the appearance changes. The shell used to call
    StyleSheet.create once at module scope with the light palette baked in, so
    a phone set to dark got a light app — which is the single most visible way
    a field tool reads as unfinished beside the web app it belongs to.
  */
  const styles = useMemo(() => makeAppStyles(theme), [theme.scheme]);

  const [tab, setTab] = useState<Tab>("scan");
  const [baseUrl, setBaseUrl] = useState(DEFAULT_API_URL);
  const [role, setRole] = useState<UserRole>("field_personnel");

  const { session, token } = useSession();
  const outbox = useOutbox({ baseUrl, role, getToken: token });

  const statusTone =
    outbox.status === "online"
      ? theme.color.success
      : outbox.status === "offline" || outbox.status === "pending"
        ? theme.color.warning
        : outbox.status === "syncing"
          ? theme.color.primary
          : theme.color.danger;

  const queueCount = outbox.snapshot.pending + outbox.snapshot.failed + outbox.snapshot.rejected;

  return (
    <SafeAreaView style={styles.screen} edges={["top", "bottom", "left", "right"]}>
      {/*
        The status bar follows the header it sits against, not the app's mood.
        In dark mode the header's teal is light enough that white icons on it
        disappear, so the bar takes dark content there and light content in the
        light theme -- the opposite pairing to the one you would guess.
      */}
      <StatusBar
        barStyle={theme.scheme === "dark" ? "dark-content" : "light-content"}
        backgroundColor={theme.color.primary}
      />

      <View style={styles.header}>
        <Text style={styles.headerTitle}>IdentiPet Field</Text>
        <Text style={styles.headerSub}>City Veterinary Office</Text>
      </View>

      {/*
        Connectivity is shown persistently, not only on the Queue tab. Someone
        capturing households needs to know at a glance whether their work has
        left the device — finding out at the end of the day is too late.
      */}
      <View style={[styles.statusBar, { borderBottomColor: statusTone }]}>
        <View style={[styles.statusDot, { backgroundColor: statusTone }]} />
        <Text style={styles.statusText}>{STATUS_TEXT[outbox.status]}</Text>
        {queueCount > 0 ? <Text style={styles.statusCount}>{queueCount} queued</Text> : null}
      </View>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {tab === "scan" ? <ScanScreen baseUrl={baseUrl} role={role} /> : null}
        {tab === "capture" ? <CaptureScreen onCaptured={outbox.refresh} /> : null}
        {tab === "queue" ? <QueueScreen outbox={outbox} /> : null}
        {tab === "settings" ? (
          <View style={{ gap: 16 }}>
            <AppearanceCard />

            <Card>
              <CardTitle>Server</CardTitle>
              <Hint>
                A phone cannot reach your laptop on localhost. Use its address on this Wi-Fi
                network, e.g. http://192.168.1.4:3000
              </Hint>
              <Field
                label="Server address"
                value={baseUrl}
                onChangeText={setBaseUrl}
                keyboardType="url"
                autoCapitalize="none"
              />
            </Card>

            <SignInCard baseUrl={baseUrl} />

            {/*
              The role switcher survives, and only while nobody is signed in.

              It selects which seeded person a request is attributed to on a
              server running fixture data, and the server ignores it entirely
              once real records are behind it. Leaving it visible beside a real
              session would suggest somebody can change their own role by
              tapping a chip, which is the opposite of what the capability
              matrix is for.
            */}
            {session ? null : (
              <Card>
                <CardTitle>Development role</CardTitle>
                <Hint>
                  Used only against a server running fixture data. Sign in above to work against
                  real records — a real server ignores this entirely.
                </Hint>
                <View style={styles.roleRow}>
                  {ROLES.map((r) => (
                    <Chip
                      key={r}
                      label={ROLE_LABELS[r]}
                      active={r === role}
                      onPress={() => setRole(r)}
                    />
                  ))}
                </View>
              </Card>
            )}
          </View>
        ) : null}
      </ScrollView>

      <View style={styles.tabBar}>
        {TABS.map((t) => {
          const active = t.id === tab;
          const badge = t.id === "queue" && queueCount > 0 ? queueCount : null;
          return (
            <Pressable
              key={t.id}
              onPress={() => setTab(t.id)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              style={styles.tab}
            >
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                {t.label}
                {badge ? ` (${badge})` : ""}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

function makeAppStyles(theme: Theme) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.surface },

    header: {
      backgroundColor: theme.color.primary,
      paddingHorizontal: theme.space(4),
      paddingVertical: theme.space(3),
    },
    headerTitle: { color: theme.color.primaryFg, fontSize: 18, fontWeight: "700" },
    headerSub: { color: theme.color.primarySoft, fontSize: 12, marginTop: 2 },

    statusBar: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.space(2),
      paddingHorizontal: theme.space(4),
      paddingVertical: theme.space(2),
      backgroundColor: theme.color.surfaceRaised,
      borderBottomWidth: 2,
    },
    statusDot: { width: 8, height: 8, borderRadius: 4 },
    statusText: { fontSize: 12, color: theme.color.text, flex: 1 },
    statusCount: { fontSize: 12, fontWeight: "600", color: theme.color.textMuted },

    body: { padding: theme.space(4), paddingBottom: theme.space(10) },

    roleRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.space(2),
      marginTop: theme.space(3),
    },

    tabBar: {
      flexDirection: "row",
      borderTopWidth: 1,
      borderTopColor: theme.color.border,
      backgroundColor: theme.color.surfaceRaised,
    },
    tab: {
      flex: 1,
      minHeight: theme.touchTarget + 8,
      alignItems: "center",
      justifyContent: "center",
    },
    tabLabel: { fontSize: 12, color: theme.color.textSubtle },
    tabLabelActive: { color: theme.color.primary, fontWeight: "700" },
  });
}

/**
 * The provider has to sit ABOVE everything that reads the theme.
 *
 * `useTheme` inside the same component as the provider would read the context
 * it is itself creating and get the fallback, so the app it wraps is a
 * separate component rather than the same one.
 */
export default function App() {
  return (
    /*
      Above the theme, because the insets it measures are a property of the
      window rather than of the palette, and everything below needs both.
    */
    <SafeAreaProvider>
      <ThemeProvider>
        <SessionProvider>
          <FieldApp />
        </SessionProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
