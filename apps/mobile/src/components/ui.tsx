import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { theme } from "../theme";

export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

export function CardTitle({ children }: { children: ReactNode }) {
  return <Text style={styles.cardTitle}>{children}</Text>;
}

export function Hint({ children }: { children: ReactNode }) {
  return <Text style={styles.hint}>{children}</Text>;
}

export function Button({
  label,
  onPress,
  disabled,
  busy,
  variant = "primary",
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  variant?: "primary" | "secondary";
}) {
  const isDisabled = disabled || busy;
  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(isDisabled), busy: Boolean(busy) }}
      style={({ pressed }) => [
        styles.button,
        variant === "secondary" && styles.buttonSecondary,
        isDisabled && styles.buttonDisabled,
        pressed && styles.buttonPressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator
          color={variant === "primary" ? theme.color.primaryFg : theme.color.text}
        />
      ) : (
        <Text style={[styles.buttonLabel, variant === "secondary" && styles.buttonLabelSecondary]}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/**
 * Labelled text field.
 *
 * The label is a real <Text> tied to the input via accessibilityLabel rather
 * than a placeholder standing in for one — a placeholder disappears the moment
 * someone types, which leaves screen-reader users and anyone reviewing a
 * half-filled form with an unlabelled box.
 */
export function Field({
  label,
  value,
  onChangeText,
  placeholder,
  hint,
  error,
  keyboardType,
  autoCapitalize = "sentences",
  multiline,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  hint?: string;
  error?: string;
  keyboardType?: "default" | "url" | "phone-pad" | "email-address";
  autoCapitalize?: "none" | "sentences" | "words";
  multiline?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {hint ? <Text style={styles.fieldHint}>{hint}</Text> : null}
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.color.textSubtle}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        multiline={multiline}
        accessibilityLabel={label}
        style={[styles.input, multiline && styles.inputMultiline, error ? styles.inputError : null]}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

export function Chip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected: active }}
      style={[styles.chip, active && styles.chipActive]}
    >
      <Text style={[styles.chipLabel, active && styles.chipLabelActive]}>{label}</Text>
    </Pressable>
  );
}

export function Banner({
  tone,
  title,
  children,
}: {
  tone: "ok" | "warn" | "bad" | "info";
  title: string;
  children?: ReactNode;
}) {
  const toneStyle =
    tone === "ok"
      ? styles.bannerOk
      : tone === "warn"
        ? styles.bannerWarn
        : tone === "bad"
          ? styles.bannerBad
          : styles.bannerInfo;

  return (
    <View style={[styles.banner, toneStyle]} accessibilityLiveRegion="polite">
      <Text style={styles.bannerTitle}>{title}</Text>
      {children}
    </View>
  );
}

export const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.color.surfaceRaised,
    borderColor: theme.color.border,
    borderWidth: 1,
    borderRadius: theme.radius.lg,
    padding: theme.space(4),
  },
  cardTitle: { fontSize: 15, fontWeight: "700", color: theme.color.text },
  hint: { fontSize: 13, color: theme.color.textMuted, marginTop: 4, lineHeight: 18 },

  field: { marginTop: theme.space(3) },
  label: { fontSize: 13, fontWeight: "600", color: theme.color.text },
  fieldHint: { fontSize: 12, color: theme.color.textSubtle, marginTop: 2 },
  input: {
    borderColor: theme.color.borderStrong,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    minHeight: theme.touchTarget,
    paddingHorizontal: theme.space(3),
    marginTop: theme.space(1),
    color: theme.color.text,
  },
  inputMultiline: { minHeight: 88, paddingTop: theme.space(2), textAlignVertical: "top" },
  inputError: { borderColor: theme.color.danger },
  error: { color: theme.color.danger, fontSize: 12, marginTop: 4 },

  button: {
    backgroundColor: theme.color.primary,
    borderRadius: theme.radius.md,
    minHeight: theme.touchTarget,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.space(4),
    marginTop: theme.space(3),
  },
  buttonSecondary: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: theme.color.borderStrong,
  },
  buttonDisabled: { opacity: 0.5 },
  buttonPressed: { opacity: 0.85 },
  buttonLabel: { color: theme.color.primaryFg, fontWeight: "600" },
  buttonLabelSecondary: { color: theme.color.text },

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

  banner: {
    borderRadius: theme.radius.md,
    borderWidth: 1,
    padding: theme.space(3),
    marginTop: theme.space(3),
    gap: 4,
  },
  bannerOk: { backgroundColor: theme.color.successSoft, borderColor: theme.color.success },
  bannerWarn: { backgroundColor: theme.color.warningSoft, borderColor: theme.color.warning },
  bannerBad: { backgroundColor: theme.color.dangerSoft, borderColor: theme.color.danger },
  bannerInfo: { backgroundColor: theme.color.primarySoft, borderColor: theme.color.primary },
  bannerTitle: { fontWeight: "700", color: theme.color.text },
  bodyText: { fontSize: 13, lineHeight: 19, color: theme.color.textMuted },
});
