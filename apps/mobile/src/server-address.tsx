import { useCallback, useEffect, useState } from "react";
import { Alert, View } from "react-native";
import { DEFAULT_API_URL } from "./api";
import { normaliseDeployment, type StaffScope } from "./scope";
import { Button, Card, CardTitle, Field, Hint } from "./components/ui";

/**
 * Which IdentiPet server this phone works against, and how it changes.
 *
 * ## Typing is not choosing
 *
 * The address used to be the text field itself: every keystroke moved every
 * request to a half-typed server, and the next request carrying this phone's
 * session to that address signed it out mid-word. The field is now a draft;
 * nothing changes until "Use this address".
 *
 * ## A different server signs out first
 *
 * A session belongs to one server (use-session.tsx keys every saved copy by
 * account AND deployment). Choosing another server signs out through the one
 * sign-out path, with its rules: this account's saved copies and Tag storage
 * go, and work not yet sent stays sealed on the phone for this account on its
 * own server, sent when that account signs in there again. Then the sign-in
 * screen opens for the new server.
 *
 * ## The address follows the stored session
 *
 * The chosen address is not stored, but the session's server is. Until
 * somebody chooses, the address IS the signed-in session's server, so a phone
 * signed in to another server reopens on it instead of signing itself out on
 * the first request to the built-in one.
 *
 * ## A way back from the sign-in screen
 *
 * Choosing another server signs out, and a signed-out phone shows only the
 * sign-in screen. With a mistyped or dead address that screen was a dead end
 * until the app was restarted. When the address is not the built-in one, the
 * sign-in screen now offers "Use the built-in address" (`resetToBuiltIn`).
 */
export function useServerAddress(
  scope: StaffScope | null,
  signOut: () => Promise<void>,
): {
  baseUrl: string;
  change: (next: string) => Promise<void>;
  /** Whether the address in use is the one built into the app. */
  builtIn: boolean;
  /** Back to the built-in address, through the same rules as `change`. */
  resetToBuiltIn: () => Promise<void>;
} {
  const [chosen, setChosen] = useState<string | null>(null);
  const baseUrl = chosen ?? serverOf(scope);

  // Pin the session's server once known, so signing out does not jump back.
  useEffect(() => {
    if (chosen === null && scope) setChosen(serverOf(scope));
  }, [chosen, scope]);

  const change = useCallback(
    (next: string) => {
      const address = next.trim();
      if (!isServerAddress(address)) return Promise.resolve();
      // signOut clears the session synchronously before its first await, so
      // the new address is never paired with the old session.
      const leaving =
        scope && normaliseDeployment(address) !== scope.deployment ? signOut() : Promise.resolve();
      setChosen(address);
      return leaving;
    },
    [scope, signOut],
  );

  return {
    baseUrl,
    change,
    builtIn: isBuiltInAddress(baseUrl),
    resetToBuiltIn: () => change(DEFAULT_API_URL),
  };
}

/** Whether `address` is the server built into the app, however it is spelled. */
export function isBuiltInAddress(address: string): boolean {
  return normaliseDeployment(address) === normaliseDeployment(DEFAULT_API_URL);
}

function serverOf(scope: StaffScope | null): string {
  return scope && scope.deployment !== normaliseDeployment(DEFAULT_API_URL)
    ? scope.deployment
    : DEFAULT_API_URL;
}

/** A full web address: http(s), a host, nothing else. */
export function isServerAddress(text: string): boolean {
  try {
    const url = new URL(text.trim());
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/** Settings → Server. */
export function ServerAddressCard({
  baseUrl,
  signedIn,
  onChange,
}: {
  baseUrl: string;
  signedIn: boolean;
  onChange: (next: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(baseUrl);
  useEffect(() => setDraft(baseUrl), [baseUrl]);

  const valid = isServerAddress(draft);
  const changed = valid && normaliseDeployment(draft) !== normaliseDeployment(baseUrl);
  const builtIn = isBuiltInAddress(baseUrl);

  const choose = (next: string) => {
    if (!signedIn) {
      void onChange(next);
      return;
    }
    Alert.alert(
      "Change server?",
      "This signs you out of this phone. Work not yet sent stays on this phone for your account, and is sent when you sign in to this server again.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Sign out and change", style: "destructive", onPress: () => void onChange(next) },
      ],
    );
  };

  return (
    <Card>
      <CardTitle>Server</CardTitle>
      <Hint>
        The IdentiPet server this phone works against. It is built into the app; change it only if
        the office tells you to.
      </Hint>
      <Field
        label="Server address"
        value={draft}
        onChangeText={setDraft}
        keyboardType="url"
        autoCapitalize="none"
      />
      {draft.trim() && !valid ? <Hint>Enter the full address, starting with https://</Hint> : null}
      {changed ? (
        <View style={{ gap: 8 }}>
          {signedIn ? <Hint>Changing the server signs you out of this phone.</Hint> : null}
          <Button label="Use this address" onPress={() => choose(draft)} />
        </View>
      ) : null}
      {builtIn ? (
        <Hint>This is the built-in address.</Hint>
      ) : (
        <Button
          label="Use the built-in address"
          variant="secondary"
          onPress={() => choose(DEFAULT_API_URL)}
        />
      )}
    </Card>
  );
}
