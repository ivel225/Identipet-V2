import { useMemo, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { Text, TextColorProvider, TextInput } from "./text";
import type { RegistrationStatus, VaccinationStanding } from "@identipet/domain";
import { Icon, type Glyph } from "./icons";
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
      // The web's `rounded-2xl`, which is what a card is over there now.
      borderRadius: t.radius.xl,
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
      flexDirection: "row",
      gap: t.space(2),
      backgroundColor: t.color.primary,
      borderRadius: t.radius.md,
      minHeight: t.touchTarget,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: t.space(4),
      marginTop: t.space(3),
    },
    buttonInline: { alignSelf: "flex-start" },
    buttonCompact: { marginTop: 0, paddingHorizontal: t.space(3) },
    buttonSecondary: {
      backgroundColor: "transparent",
      borderWidth: 1,
      borderColor: t.color.borderStrong,
    },
    buttonSelected: {
      backgroundColor: t.color.primary,
      borderColor: t.color.primary,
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
    buttonLabelSelected: { color: t.color.primaryFg },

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

    /*
      The badge, and the mark inside it.

      The web draws two kinds — a filled dot for registration, a hollow ring
      for vaccination — so that the two badges sitting side by side in the same
      colour are still distinguishable to somebody who cannot tell green from
      amber. That distinction is the reason for the second mark style, and it
      is worth carrying over rather than simplifying away.
    */
    badge: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      borderRadius: 999,
      borderWidth: 1,
      paddingHorizontal: t.space(2),
      paddingVertical: 3,
    },
    badgeLabel: { fontSize: 11, fontWeight: "600" },
    badgeMark: { width: 6, height: 6, borderRadius: 3 },
    badgeMarkRing: { backgroundColor: "transparent", borderWidth: 1.5 },

    /*
      One list, rules between records — the treatment the web register uses.

      Not a card per row: fifty bordered boxes down a phone screen reads as
      fifty unrelated things, and the register is one thing with rows in it.
    */
    list: {
      backgroundColor: t.color.surfaceRaised,
      borderColor: t.color.border,
      borderWidth: 1,
      borderRadius: t.radius.xl,
      overflow: "hidden",
    },
    listTitle: {
      fontSize: 15,
      fontWeight: "700",
      color: t.color.text,
      paddingHorizontal: t.space(4),
      paddingTop: t.space(3.5),
      paddingBottom: t.space(1),
    },
    listRow: {
      paddingHorizontal: t.space(4),
      paddingVertical: t.space(3),
      gap: 4,
    },
    listRowPressed: { backgroundColor: t.color.surfaceSunken },
    listRowDivider: { borderTopWidth: 1, borderTopColor: t.color.border },
    listRowBody: { flex: 1, minWidth: 0, gap: 4 },
    listRowLead: { flexDirection: "row", alignItems: "center", gap: t.space(3) },
    listRowTitle: { fontSize: 15, fontWeight: "600", color: t.color.text },
    listRowMeta: { fontSize: 13, color: t.color.textMuted },
    listRowBadges: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: t.space(1.5),
      marginTop: 2,
    },

    pageTitle: { fontSize: 26, fontWeight: "700", color: t.color.text },
    pageSub: { fontSize: 14, color: t.color.textMuted, lineHeight: 20 },

    /* The empty state, which every list needs and only one of them had. */
    empty: { padding: t.space(6), alignItems: "center", gap: 6 },
    emptyTitle: { fontSize: 15, fontWeight: "600", color: t.color.text, textAlign: "center" },
    emptyBody: { fontSize: 13, color: t.color.textMuted, textAlign: "center", lineHeight: 19 },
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
  icon,
  inline,
  compact,
  accessibilityLabel,
  selected,
}: {
  label: string;
  /** A fuller spoken name, for a button repeated per item ("Correct Anti-Rabies, 10 May"). */
  accessibilityLabel?: string;
  /** A non-pressable current choice that remains announced as selected. */
  selected?: boolean;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  variant?: "primary" | "secondary";
  /** A glyph before the label, as the console's primary buttons carry. */
  icon?: Glyph;
  /** No top margin, for a button sitting in a row rather than under one. */
  compact?: boolean;
  /**
   * Sized to its label rather than the screen.
   *
   * The console's page actions — Register owner, Register pet — sit at the top
   * left at their own width, and only the one main action per screen goes full
   * width. A screen where every button is full width has no primary action,
   * because they all look like one.
   */
  inline?: boolean;
}) {
  const styles = useStyles();
  const t = useTheme();
  const isDisabled = disabled || busy;

  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled || selected}
      accessibilityRole="button"
      // Named explicitly: while busy the label is swapped for a spinner, and a
      // Pressable with no label is read out by its state ("busy") instead.
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{
        disabled: Boolean(isDisabled),
        busy: Boolean(busy),
        selected: Boolean(selected),
      }}
      style={({ pressed }) => [
        styles.button,
        variant === "secondary" && styles.buttonSecondary,
        selected && styles.buttonSelected,
        inline && styles.buttonInline,
        compact && styles.buttonCompact,
        isDisabled && !selected && styles.buttonDisabled,
        pressed && (variant === "secondary" ? styles.buttonPressedSecondary : styles.buttonPressed),
      ]}
    >
      {busy ? (
        <ActivityIndicator color={variant === "primary" ? t.color.primaryFg : t.color.text} />
      ) : (
        <>
          {icon ? (
            <Icon
              name={icon}
              size={18}
              color={variant === "secondary" ? t.color.text : t.color.primaryFg}
            />
          ) : null}
          <Text
            style={[
              styles.buttonLabel,
              variant === "secondary" && styles.buttonLabelSecondary,
              selected && styles.buttonLabelSelected,
            ]}
          >
            {label}
          </Text>
        </>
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
  autoComplete,
  returnKeyType,
  onSubmitEditing,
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
  /*
    What Android's autofill should offer here.

    `textContentType` below is the iOS half and was already set; this is the
    Android one, and without it a password manager has nothing to match on —
    which on a shared office phone means people type a password by hand every
    shift, or pick a memorable one.
  */
  autoComplete?: "email" | "username" | "password" | "off";
  returnKeyType?: "next" | "go" | "done";
  onSubmitEditing?: () => void;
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
        autoComplete={autoComplete}
        returnKeyType={returnKeyType}
        onSubmitEditing={onSubmitEditing}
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
  accessibilityLabel,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  /** A fuller spoken name, for chips repeated per item ("Change role for Ana Reyes"). */
  accessibilityLabel?: string;
}) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="radio"
      accessibilityState={{ selected: active }}
      style={[styles.chip, active && styles.chipActive]}
    >
      <Text style={[styles.chipLabel, active && styles.chipLabelActive]}>{label}</Text>
    </Pressable>
  );
}

type Tone = "neutral" | "success" | "warning" | "danger" | "info";

function toneColors(t: Theme, tone: Tone): { fg: string; bg: string; border: string } {
  switch (tone) {
    case "success":
      return { fg: t.color.success, bg: t.color.successSoft, border: t.color.success };
    case "warning":
      return { fg: t.color.warning, bg: t.color.warningSoft, border: t.color.warning };
    case "danger":
      return { fg: t.color.danger, bg: t.color.dangerSoft, border: t.color.danger };
    case "info":
      return { fg: t.color.info, bg: t.color.infoSoft, border: t.color.info };
    default:
      return { fg: t.color.textMuted, bg: t.color.surfaceSunken, border: t.color.border };
  }
}

export function Badge({
  tone,
  mark,
  children,
}: {
  tone: Tone;
  mark: "dot" | "ring";
  children: string;
}) {
  const t = useTheme();
  const styles = useStyles();
  const c = toneColors(t, tone);

  return (
    <View style={[styles.badge, { backgroundColor: c.bg, borderColor: c.border }]}>
      <View
        style={[
          styles.badgeMark,
          mark === "ring"
            ? [styles.badgeMarkRing, { borderColor: c.fg }]
            : { backgroundColor: c.fg },
        ]}
      />
      <Text style={[styles.badgeLabel, { color: c.fg }]}>{children}</Text>
    </View>
  );
}

const REGISTRATION: Record<RegistrationStatus, { tone: Tone; label: string }> = {
  draft: { tone: "neutral", label: "Draft" },
  pending: { tone: "warning", label: "Pending" },
  verified: { tone: "success", label: "Verified" },
  rejected: { tone: "danger", label: "Rejected" },
};

const STANDING: Record<VaccinationStanding, { tone: Tone; label: string }> = {
  current: { tone: "success", label: "Up to date" },
  due_soon: { tone: "warning", label: "Due soon" },
  overdue: { tone: "danger", label: "Overdue" },
  none: { tone: "neutral", label: "No records" },
};

/**
 * The two badges the register lists with, wording and tone taken from the web.
 *
 * They name their axis out loud — "Registration: Verified" — for the same
 * reason the web hides that phrase in a screen-reader-only span: "Verified"
 * beside "Up to date" in the same colour is ambiguous the moment you cannot
 * see which position each badge sits in.
 */
/**
 * What a record still lacks, as plain amber labels: "No contact number",
 * "No email".
 *
 * The website's treatment, from the same rule in @identipet/domain, so both
 * apps list the same gaps in the same words. Text rather than a pill: a
 * missing email is not an error, and should not shout like one.
 *
 * `items` is optional because a saved copy kept before this field existed
 * has none, and must still open.
 */
export function MissingInfo({ items }: { items?: readonly string[] }) {
  const theme = useTheme();
  if (!items || items.length === 0) return null;

  return (
    <>
      {items.map((item) => (
        <Text key={item} style={{ color: theme.color.warning, fontSize: 12, fontWeight: "500" }}>
          {item}
        </Text>
      ))}
    </>
  );
}

export function RegistrationBadge({ status }: { status: RegistrationStatus }) {
  const { tone, label } = REGISTRATION[status];
  return (
    <View accessibilityLabel={`Registration: ${label}`}>
      <Badge tone={tone} mark="dot">
        {label}
      </Badge>
    </View>
  );
}

export function VaccinationBadge({ standing }: { standing: VaccinationStanding }) {
  const { tone, label } = STANDING[standing];
  return (
    <View accessibilityLabel={`Vaccination: ${label}`}>
      <Badge tone={tone} mark="ring">
        {label}
      </Badge>
    </View>
  );
}

/*
  A row's `meta` may hold a line break — the pets list puts the owner on its
  own line. Spoken aloud that break is nothing, so it becomes a full stop in
  the accessible name instead.
*/
const NEWLINE = "\n";

/**
 * A register list, and one record in it.
 *
 * `title` puts the heading INSIDE the bordered box, which is where the
 * console's quick-actions card puts it. A heading floating above a bordered
 * list reads as a label for the page; a heading inside it reads as the name of
 * that list, which is what it is.
 */
export function List({ title, children }: { title?: string; children: ReactNode }) {
  const styles = useStyles();

  return (
    <View style={styles.list}>
      {title ? (
        <Text accessibilityRole="header" style={styles.listTitle}>
          {title}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

export function ListRow({
  title,
  meta,
  badges,
  first,
  icon,
  onPress,
}: {
  title: string;
  meta?: string | null;
  badges?: ReactNode;
  first?: boolean;
  /** A glyph at the head of the row, as the console's quick actions carry. */
  icon?: Glyph;
  onPress?: () => void;
}) {
  const styles = useStyles();

  const body = (
    <View style={styles.listRowBody}>
      <Text style={styles.listRowTitle}>{title}</Text>
      {badges ? <View style={styles.listRowBadges}>{badges}</View> : null}
      {meta ? <Text style={styles.listRowMeta}>{meta}</Text> : null}
    </View>
  );

  if (!onPress) {
    return <View style={[styles.listRow, !first && styles.listRowDivider]}>{body}</View>;
  }

  return (
    <Pressable
      onPress={onPress}
      /*
        Announced as a button, which it was not.

        A Pressable with no role is a plain view to a screen reader: the
        chevron says "this goes somewhere" to anybody who can see it and to
        nobody who cannot. The console's rows are links and carry that meaning
        for free.
      */
      accessibilityRole="button"
      accessibilityLabel={meta ? `${title}. ${meta.split(NEWLINE).join(". ")}` : title}
      style={({ pressed }) => [
        styles.listRow,
        styles.listRowLead,
        !first && styles.listRowDivider,
        pressed && styles.listRowPressed,
      ]}
    >
      {icon ? <Icon name={icon} size={20} /> : null}
      {body}
      {/*
        The affordance that says this line goes somewhere, which the console's
        rows have and these did not. Without it a row that opens a record and
        a row that is merely a record look identical.
      */}
      <Icon name="chevron-right" size={18} />
    </Pressable>
  );
}

/** What a list says when it has nothing to list. */
export function EmptyState({ title, children }: { title: string; children?: string }) {
  const styles = useStyles();
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{title}</Text>
      {children ? <Text style={styles.emptyBody}>{children}</Text> : null}
    </View>
  );
}

/**
 * The title and one sentence under it that every console page opens with.
 *
 * The phone's screens went straight into a control, which reads as an app that
 * assumes you already know where you are. One line of orientation is what the
 * web app spends on the same problem.
 */
export function PageHeader({ title, children }: { title: string; children?: string }) {
  const styles = useStyles();
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.pageTitle}>{title}</Text>
      {children ? <Text style={styles.pageSub}>{children}</Text> : null}
    </View>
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
      {/* Body text that names no colour is readable on the box in either theme. */}
      <TextColorProvider value={StyleSheet.flatten(styles.bodyText).color as string | undefined}>
        {children}
      </TextColorProvider>
    </View>
  );
}
