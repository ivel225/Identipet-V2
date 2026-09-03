import { useMemo, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useTheme } from "../use-theme";
import type { Theme } from "../theme";

/**
 * The field app's primitives.
 *
 * Every style is built FROM the theme rather than declared against a fixed
 * palette, which is what lets the app follow the system appearance. The
 * previous version called `StyleSheet.create` once at module scope with the
 * light palette baked in, so a dark-mode phone got light cards regardless.
 *
 * `useStyles` memoises on the resolved colours, so the sheet is rebuilt when
 * the appearance changes and not on every render.
 */

export function makeStyles(t: Theme) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: t.color.surface },

    card: {
      backgroundColor: t.color.surfaceRaised,
      borderColor: t.color.border,
      borderWidth: 1,
      borderRadius: t.radius.lg,
      padding: t.space(4),
    },
    cardTitle: { fontSize: 15, fontWeight: "700", color: t.color.text },
    hint: { fontSize: 13, color: t.color.textMuted, marginTop: 4, lineHeight: 18 },

    /**
     * The micro-label voice, shared with the web app.
     *
     * Small, semibold, widely tracked, uppercase, subtle. It is the most
     * recognisable thing about either screen, so it is the one treatment that
     * has to match exactly for the two to read as one system.
     */
    sectionLabel: {
      fontSize: t.label.fontSize,
      fontWeight: t.label.fontWeight,
      letterSpacing: t.label.letterSpacing,
      textTransform: t.label.textTransform,
      color: t.color.textSubtle,
    },

    field: { marginTop: t.space(3) },
    label: { fontSize: 13, fontWeight: "600", color: t.color.text },
    fieldHint: { fontSize: 12, color: t.color.textSubtle, marginTop: 2 },
    input: {
      backgroundColor: t.color.surfaceRaised,
      borderColor: t.color.borderStrong,
      borderWidth: 1,
      borderRadius: t.radius.md,
      minHeight: t.touchTarget,
      paddingHorizontal: t.space(3),
      marginTop: t.space(1),
      fontSize: 15,
      color: t.color.text,
    },
    inputMultiline: { minHeight: 88, paddingTop: t.space(2), textAlignVertical: "top" },
    inputError: { borderColor: t.color.danger },
    error: { color: t.color.danger, fontSize: 12, marginTop: 4 },

    button: {
      backgroundColor: t.color.primary,
      borderRadius: t.radius.md,
      minHeight: t.touchTarget,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: t.space(4),
      marginTop: t.space(3),
    },
    buttonSecondary: {
      backgroundColor: "transparent",
      borderWidth: 1,
      borderColor: t.color.borderStrong,
    },
    buttonDisabled: { opacity: 0.5 },
    /*
      Pressed state is a scale, matching the web's `active:scale-[0.985]`.
      Opacity alone reads as "this control is disabled" on a phone in daylight,
      which is the one place it must not.
    */
    buttonPressed: { transform: [{ scale: 0.985 }], backgroundColor: t.color.primaryHover },
    buttonPressedSecondary: {
      transform: [{ scale: 0.985 }],
      backgroundColor: t.color.surfaceSunken,
    },
    buttonLabel: { color: t.color.primaryFg, fontWeight: "600", fontSize: 15 },
    buttonLabelSecondary: { color: t.color.text },

    chip: {
      backgroundColor: t.color.surfaceRaised,
      borderColor: t.color.borderStrong,
      borderWidth: 1,
      borderRadius: 999,
      minHeight: t.touchTarget,
      justifyContent: "center",
      paddingHorizontal: t.space(4),
    },
    chipActive: { backgroundColor: t.color.primary, borderColor: t.color.primary },
    chipLabel: { fontSize: 13, color: t.color.textMuted },
    chipLabelActive: { color: t.color.primaryFg, fontWeight: "600" },

    banner: {
      borderRadius: t.radius.md,
      borderWidth: 1,
      padding: t.space(3),
      marginTop: t.space(3),
      gap: 4,
    },
    bannerOk: { backgroundColor: t.color.successSoft, borderColor: t.color.success },
    bannerWarn: { backgroundColor: t.color.warningSoft, borderColor: t.color.warning },
    bannerBad: { backgroundColor: t.color.dangerSoft, borderColor: t.color.danger },
    bannerInfo: { backgroundColor: t.color.infoSoft, borderColor: t.color.info },
    bannerTitle: { fontWeight: "700", color: t.color.text },

    bodyText: { fontSize: 13, lineHeight: 19, color: t.color.textMuted },
  });
}

export type Styles = ReturnType<typeof makeStyles>;

/** The stylesheet for the current appearance. Rebuilt only when it changes. */
export function useStyles(): Styles {
  const t = useTheme();
  return useMemo(() => makeStyles(t), [t.scheme]);
}

export function Card({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.card}>{children}</View>;
}

export function CardTitle({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <Text style={styles.cardTitle}>{children}</Text>;
}

export function Hint({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <Text style={styles.hint}>{children}</Text>;
}

/** A small uppercase heading. The web's `SectionLabel`, in the same voice. */
export function SectionLabel({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <Text accessibilityRole="header" style={styles.sectionLabel}>
      {children}
    </Text>
  );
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
  const styles = useStyles();
  const t = useTheme();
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
        pressed && (variant === "secondary" ? styles.buttonPressedSecondary : styles.buttonPressed),
      ]}
    >
      {busy ? (
        <ActivityIndicator color={variant === "primary" ? t.color.primaryFg : t.color.text} />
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
  secureTextEntry,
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
  /** Masks the value and asks the keyboard not to learn it. Passwords only. */
  secureTextEntry?: boolean;
}) {
  const styles = useStyles();
  const t = useTheme();

  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {hint ? <Text style={styles.fieldHint}>{hint}</Text> : null}
      <TextInput
        value={value}
        onChangeText={onChangeText}
        secureTextEntry={secureTextEntry}
        /*
          Tells iOS this is a password, so it is offered to the password
          manager rather than to the keyboard's suggestion store — where it
          would otherwise surface as an autocomplete in another app.
          `autoCorrect` is already false for every field below.
        */
        textContentType={secureTextEntry ? "password" : undefined}
        placeholder={placeholder}
        placeholderTextColor={t.color.textSubtle}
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
  const styles = useStyles();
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
  const styles = useStyles();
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
