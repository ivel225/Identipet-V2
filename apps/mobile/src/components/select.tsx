import { useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "./text";
import { Icon } from "./icons";
import { useTheme } from "../use-theme";
import type { Theme } from "../theme";

/**
 * The console's filter dropdown, as a phone can have one.
 *
 * The registers filtered by a row of chips here and by `<select>` elements in
 * the browser. Chips work, and they stop working at four options: species and
 * status together put seven targets across a 375-point screen, wrapping onto
 * two lines above a list that is the actual subject of the page.
 *
 * So this is a button that opens a sheet, which is what a `<select>` IS on a
 * phone — the browser draws exactly this for the console's own dropdowns. The
 * difference is that this one can be styled to match everything around it.
 *
 * A Modal rather than an absolutely-positioned panel: the app's body is a
 * ScrollView, and a panel inside it is clipped by the first ancestor with
 * `overflow: hidden` — which the register list has. That was worth finding out
 * once.
 */
export function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const theme = useTheme();
  const styles = useMemo(() => makeSelectStyles(theme), [theme.scheme]);
  const [open, setOpen] = useState(false);

  const current = options.find((o) => o.id === value);

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${current?.label ?? "any"}. Change.`}
        style={({ pressed }) => [styles.control, pressed && styles.controlPressed]}
      >
        <Text style={styles.value} numberOfLines={1}>
          {current?.label ?? label}
        </Text>
        <Icon name="chevron-down" size={16} />
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
        // Android's back button closes it, which is what onRequestClose is for
        // — without it the sheet is a trap on the one platform this ships to.
      >
        <Pressable style={styles.scrim} onPress={() => setOpen(false)}>
          {/*
            The sheet swallows presses that land on it, so choosing an option
            does not also register as a press on the scrim behind it.
          */}
          <Pressable style={styles.sheet} onPress={() => {}}>
            <Text style={styles.sheetTitle}>{label}</Text>

            <ScrollView bounces={false}>
              {options.map((option) => {
                const active = option.id === value;
                return (
                  <Pressable
                    key={option.id}
                    onPress={() => {
                      onChange(option.id);
                      setOpen(false);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={({ pressed }) => [
                      styles.option,
                      pressed && styles.optionPressed,
                      active && styles.optionActive,
                    ]}
                  >
                    <Text style={[styles.optionLabel, active && styles.optionLabelActive]}>
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

function makeSelectStyles(theme: Theme) {
  return StyleSheet.create({
    control: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: theme.space(1),
      minHeight: theme.touchTarget,
      paddingLeft: theme.space(3),
      paddingRight: theme.space(2),
      borderWidth: 1,
      borderColor: theme.color.borderStrong,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.surfaceRaised,
    },
    controlPressed: { backgroundColor: theme.color.surfaceSunken },
    value: { flexShrink: 1, fontSize: 14, color: theme.color.text },

    scrim: {
      flex: 1,
      justifyContent: "flex-end",
      backgroundColor: "rgba(0,0,0,0.45)",
    },
    sheet: {
      maxHeight: "60%",
      paddingBottom: theme.space(6),
      borderTopLeftRadius: theme.radius.xl,
      borderTopRightRadius: theme.radius.xl,
      borderTopWidth: 1,
      borderColor: theme.color.border,
      backgroundColor: theme.color.surfaceRaised,
    },
    sheetTitle: {
      ...theme.label,
      color: theme.color.textSubtle,
      paddingHorizontal: theme.space(4),
      paddingTop: theme.space(4),
      paddingBottom: theme.space(2),
    },
    option: {
      minHeight: theme.touchTarget,
      justifyContent: "center",
      paddingHorizontal: theme.space(4),
    },
    optionPressed: { backgroundColor: theme.color.surfaceSunken },
    optionActive: { backgroundColor: theme.color.primarySoft },
    optionLabel: { fontSize: 15, color: theme.color.text },
    optionLabelActive: { color: theme.color.primary, fontWeight: "700" },
  });
}
