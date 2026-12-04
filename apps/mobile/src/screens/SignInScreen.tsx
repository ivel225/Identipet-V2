import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "../components/text";
import { Banner, Button, Field, useStyles } from "../components/ui";
import { BrandMark } from "../components/icons";
import { useSession } from "../use-session";
import { useTheme } from "../use-theme";
import type { Theme } from "../theme";
import { useMemo } from "react";

/**
 * Signing in, as the first thing the app shows.
 *
 * The form itself already existed — buried in Settings, three taps from the
 * screen somebody opens the app on. So the app started signed out, said "Not
 * signed in" in the corner, and gave no indication of where to fix that; the
 * console, by contrast, will not show you a single record until you have.
 *
 * This is that page. Same lock-up, same sentence, same footnote about who
 * creates accounts.
 *
 * ## The server address is shown, not asked for
 *
 * It used to be a field here, because a phone has to know where the office
 * machine is and a browser does not. That was solving the problem in the wrong
 * place: the app can work the address out — it is the machine that served this
 * bundle — so it does, and this screen merely states which one it will use.
 * Changing it is a Settings matter, for the rare case the built-in answer is
 * wrong.
 *
 * ## The way past appears only when the server says it has no accounts
 *
 * There WAS an unconditional "Continue without signing in" here, to keep the
 * fixture-data path the app is tested and demonstrated with. It was wrong: the
 * pilot server runs on the real database, where the development role is
 * refused, so the button offered staff an app in which every read comes back
 * 401 — empty lists, no map, no records. A door that looks like a way in and
 * is not.
 *
 * A fixtures server answers `/api/auth/token` with 501 and a sentence saying
 * it has no accounts. So the offer is made in response to THAT, once, rather
 * than standing on the screen in front of everybody. Nobody can reach it on a
 * server that has accounts, because such a server never sends it.
 */
export function SignInScreen({
  baseUrl,
  onSkip,
  onUseBuiltIn,
}: {
  baseUrl: string;
  onSkip: () => void;
  /**
   * Given only when the address is not the built-in one: the way back from a
   * mistyped or dead address chosen in Settings, which this screen otherwise
   * has no route to while signed out.
   */
  onUseBuiltIn?: () => void;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const own = useMemo(() => makeSignInStyles(theme), [theme.scheme]);
  const { signIn } = useSession();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /* Set only when the server itself reports it runs on fixture data. */
  const [fixtures, setFixtures] = useState(false);

  async function submit() {
    if (busy || !email.trim() || !password) return;

    setBusy(true);
    setProblem(null);

    try {
      const outcome = await signIn(baseUrl, email.trim(), password);

      /*
        On success this component simply stops being rendered — the shell
        watches the session. Nothing is cleared here on the way out, because
        the password lives in this component's state and the component is
        going away with it.
      */
      if (outcome.kind === "signed_in" || outcome.kind === "superseded") return;

      setProblem(outcome.message);

      /*
        501 is this server saying it has no auth service at all — fixture
        data. Not a credential problem, and no amount of retyping fixes it.
      */
      if (outcome.kind === "refused" && outcome.status === 501) setFixtures(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      /*
        iOS moves the view; Android resizes the window itself, and doing both
        leaves the button under the keyboard by exactly its own height.
      */
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        contentContainerStyle={own.page}
        keyboardShouldPersistTaps="handled"
        bounces={false}
      >
        <View style={styles.card}>
          <View style={own.lockup}>
            <View style={own.mark}>
              <BrandMark size={24} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.sectionLabel}>City Veterinary Office</Text>
              {/*
                The product, not the task. "Sign in" is what the button says;
                a heading repeating it would leave the screen with no name.
              */}
              <Text style={own.wordmark}>IdentiPet</Text>
            </View>
          </View>

          <Text style={own.blurb}>Sign in with the account the office issued you.</Text>

          {problem ? (
            <Banner tone="bad" title="That did not sign you in">
              <Text style={styles.bodyText}>{problem}</Text>
            </Banner>
          ) : null}

          <Field
            label="Email address"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoComplete="email"
            returnKeyType="next"
            placeholder="name@cdo.local"
          />

          <Field
            label="Password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="password"
            returnKeyType="go"
            onSubmitEditing={() => void submit()}
          />

          <Button
            label={busy ? "Signing in…" : "Sign in"}
            onPress={() => void submit()}
            busy={busy}
            disabled={!email.trim() || !password}
          />

          {/*
            Stated so a failure to connect is diagnosable without leaving the
            screen — "could not reach the server" means nothing unless you can
            see which server it tried.
          */}
          <Text style={own.serverNote}>Signing in to {baseUrl}</Text>
          {onUseBuiltIn ? (
            <View style={{ gap: 4 }}>
              <Text style={own.footnote}>
                This is not the address built into the app. If it was changed by mistake, go back to
                the built-in one.
              </Text>
              <Button
                label="Use the built-in address"
                variant="secondary"
                onPress={() => {
                  setProblem(null);
                  setFixtures(false);
                  onUseBuiltIn();
                }}
              />
            </View>
          ) : null}
        </View>

        {fixtures ? (
          <View style={{ gap: 4 }}>
            <Button label="Continue with fixture data" variant="secondary" onPress={onSkip} />
            <Text style={own.footnote}>
              This server has no accounts. The app will work as the development role, which only a
              fixtures server accepts — a real one refuses it.
            </Text>
          </View>
        ) : null}

        <Text style={own.footnote}>
          Accounts are created by an administrator. There is no self-registration: this register
          holds household addresses, and who may open it is a decision the office makes.
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function makeSignInStyles(theme: Theme) {
  return StyleSheet.create({
    page: {
      flexGrow: 1,
      justifyContent: "center",
      gap: theme.space(4),
      padding: theme.space(4),
      paddingBottom: theme.space(10),
    },
    lockup: { flexDirection: "row", alignItems: "center", gap: theme.space(3) },
    mark: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.lg,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.color.primary,
    },
    wordmark: { fontSize: 22, fontWeight: "700", color: theme.color.text, marginTop: 1 },
    serverNote: {
      fontSize: 12,
      color: theme.color.textSubtle,
      marginTop: theme.space(3),
      textAlign: "center",
    },
    blurb: {
      fontSize: 14,
      lineHeight: 20,
      color: theme.color.textMuted,
      marginTop: theme.space(3),
    },
    footnote: {
      fontSize: 12,
      lineHeight: 18,
      color: theme.color.textSubtle,
      paddingHorizontal: theme.space(1),
    },
  });
}
