import { useState } from "react";
import { View } from "react-native";
import { signOutWithWarning } from "../unsent";
import { Text } from "./text";
import { ROLE_LABELS } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Field, Hint } from "./ui";
import { useSession } from "../use-session";
import { useTheme } from "../use-theme";

/**
 * Signing the device in.
 *
 * The browser signs in through a Server Action, which writes session cookies a
 * later request can carry. A phone has no cookie jar the server can read, so
 * it exchanges credentials for a bearer token once and sends that token on
 * everything afterwards.
 *
 * ## The password never rests here
 *
 * It exists in this component's state for as long as the form is on screen and
 * is not stored anywhere. What is kept is the token, and it is kept in
 * `expo-secure-store` — the iOS Keychain and the Android Keystore — rather
 * than AsyncStorage, which is an unencrypted file in the app's sandbox. A
 * field phone is shared, carried and occasionally lost.
 *
 * ## One message for every failure
 *
 * The server sends the same sentence for a wrong password and an unknown
 * address, so this shows whatever it was told without embellishing. The staff
 * list is four people with guessable addresses; telling them apart would make
 * the office enumerable from the car park.
 */
export function SignInCard({ baseUrl }: { baseUrl: string }) {
  const theme = useTheme();
  const { session, signIn, signOut, loading } = useSession();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit() {
    if (busy || !email.trim() || !password) return;

    setBusy(true);
    setProblem(null);

    try {
      const outcome = await signIn(baseUrl, email.trim(), password);

      if (outcome.kind === "signed_in") {
        // Cleared on success, not on failure: somebody who mistyped their
        // password should not have to retype their address too.
        setEmail("");
        setPassword("");
        return;
      }

      // Superseded: another sign-in or a sign-out happened meanwhile; it stands.
      if (outcome.kind === "superseded") return;
      setProblem(outcome.message);
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <Card>
        <CardTitle>Account</CardTitle>
        <Hint>Checking whether anyone is signed in…</Hint>
      </Card>
    );
  }

  if (session) {
    return (
      <Card>
        <CardTitle>Signed in</CardTitle>
        <Text style={{ color: theme.color.text, fontSize: 15, fontWeight: "600" }}>
          {session.displayName}
        </Text>
        <Text style={{ color: theme.color.textMuted, fontSize: 13, marginTop: 2 }}>
          {ROLE_LABELS[session.role]}
        </Text>
        <Hint>
          Requests from this phone are made as you. What you may do is decided by the server on
          every request, not by this app.
        </Hint>
        <Button label="Sign out" variant="secondary" onPress={() => signOutWithWarning(signOut)} />
      </Card>
    );
  }

  return (
    <Card>
      <CardTitle>Sign in</CardTitle>
      <Hint>
        Needed to work against real records. Without it this phone can only reach a server running
        fixture data.
      </Hint>

      <Field
        label="Email address"
        value={email}
        onChangeText={setEmail}
        placeholder="you@cagayandeoro.gov.ph"
        autoCapitalize="none"
        keyboardType="email-address"
      />

      <Field
        label="Password"
        value={password}
        onChangeText={setPassword}
        placeholder="Your password"
        autoCapitalize="none"
        secureTextEntry
      />

      <Button
        label="Sign in"
        onPress={() => void submit()}
        busy={busy}
        disabled={!email.trim() || !password}
      />

      {problem ? (
        <View style={{ marginTop: theme.space(3) }}>
          <Banner tone="bad" title="Could not sign in">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>{problem}</Text>
          </Banner>
        </View>
      ) : null}
    </Card>
  );
}
