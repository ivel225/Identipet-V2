import { useState } from "react";
import { Text } from "./text";
import { fieldErrorsFrom, passwordChangeSchema } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Field, Hint, useStyles } from "./ui";
import type { UserRole } from "@identipet/domain";
import { changeOwnPassword } from "../api";
import { useIdentity } from "../use-register";

/**
 * Change your own password, from the phone.
 *
 * This exists because the app told people to do something they could not: an
 * administrator creating an account is shown a one-time password and told the
 * staff member should change it — and on a phone there was nowhere to. Somebody
 * issued a device and a temporary password had to find a desktop first, or keep
 * the temporary one.
 *
 * Nothing about the old password is asked, because the request is made with the
 * caller's own live session: whoever holds it has already proved they are
 * signed in as this person. The server changes the password with that same
 * token, so there is no account id to pass and none to get wrong.
 */
export function PasswordCard({ baseUrl, role }: { baseUrl: string; role: UserRole }) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    const parsed = passwordChangeSchema.safeParse({
      currentPassword: current,
      newPassword: password,
      confirmPassword: confirm,
    });

    if (!parsed.success) {
      setErrors(fieldErrorsFrom(parsed.error));
      return;
    }

    setErrors({});
    setProblem(null);
    setDone(null);
    setBusy(true);
    try {
      const result = await changeOwnPassword(current, password, confirm, await identity());

      if (result.kind === "saved") {
        // Cleared on success, not kept for a second attempt. There is nothing
        // to retry, and a password left in a text field is a password on screen.
        setCurrent("");
        setPassword("");
        setConfirm("");
        setDone(result.message);
      } else if (result.kind === "invalid") {
        setErrors(result.fieldErrors);
        setProblem(result.message);
      } else {
        setProblem(result.message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle>Your password</CardTitle>
      <Hint>
        Changing it signs out every other device signed in as you. If the office gave you a
        temporary password, this is where you replace it.
      </Hint>

      {done ? (
        <Banner tone="ok" title="Password changed">
          <Text style={styles.bodyText}>{done}</Text>
        </Banner>
      ) : null}

      {problem ? (
        <Banner tone="bad" title="Not changed">
          <Text style={styles.bodyText}>{problem}</Text>
        </Banner>
      ) : null}

      <Field
        label="Current password"
        value={current}
        onChangeText={setCurrent}
        secureTextEntry
        autoCapitalize="none"
        error={errors.currentPassword?.join(" ")}
      />
      <Field
        label="New password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        error={errors.newPassword?.join(" ")}
      />
      <Field
        label="Repeat the new password"
        value={confirm}
        onChangeText={setConfirm}
        secureTextEntry
        autoCapitalize="none"
        error={errors.confirmPassword?.join(" ")}
      />

      <Button
        label="Change password"
        onPress={() => void save()}
        busy={busy}
        disabled={current === "" || password === "" || confirm === ""}
      />
    </Card>
  );
}
