import { createContext, forwardRef, useContext } from "react";
import {
  StyleSheet,
  Text as NativeText,
  TextInput as NativeTextInput,
  type TextInputProps,
  type TextProps,
  type TextStyle,
} from "react-native";

/**
 * Text in Geist, the console's typeface.
 *
 * The web app sets Geist on the whole page with one CSS variable. React Native
 * has no inherited page font, so every `Text` here goes through this component
 * instead of `react-native`'s own.
 *
 * ## Why weight picks a FILE, not a style
 *
 * Android does not synthesise weights for a bundled font: `fontFamily: "Geist"`
 * with `fontWeight: "700"` draws the regular cut, so every heading would lose
 * its weight. Each weight is therefore its own family — the file names the
 * `expo-font` config plugin embeds (`app.json`) — and `fontWeight` is removed
 * once it has chosen the file, so the platform does not try to embolden a face
 * that is already bold.
 */

const FAMILY: Record<string, string> = {
  "100": "Geist_400Regular",
  "200": "Geist_400Regular",
  "300": "Geist_400Regular",
  "400": "Geist_400Regular",
  normal: "Geist_400Regular",
  "500": "Geist_500Medium",
  "600": "Geist_600SemiBold",
  "700": "Geist_700Bold",
  bold: "Geist_700Bold",
  "800": "Geist_700Bold",
  "900": "Geist_700Bold",
};

const MONO: Record<string, string> = {
  "400": "GeistMono_400Regular",
  normal: "GeistMono_400Regular",
  "500": "GeistMono_500Medium",
  "600": "GeistMono_600SemiBold",
  "700": "GeistMono_600SemiBold",
  bold: "GeistMono_600SemiBold",
};

/** The style with Geist applied, unless a caller asked for a specific family. */
export function withGeist(style: TextProps["style"]): TextStyle {
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const weight = String(flat.fontWeight ?? "400");

  if (flat.fontFamily === "monospace") {
    const { fontWeight: _weight, ...rest } = flat;
    void _weight;
    return { ...rest, fontFamily: MONO[weight] ?? "GeistMono_400Regular" };
  }
  if (flat.fontFamily) return flat;

  const { fontWeight: _weight, ...rest } = flat;
  void _weight;
  return { ...rest, fontFamily: FAMILY[weight] ?? "Geist_400Regular" };
}

/*
  The colour for text that names none, inside a container that sets one.

  React Native has no inherited text colour between views: an unstyled Text is
  drawn in the platform default, black on Android. Inside a Banner in dark mode
  that was black on a dark green, blue or amber box ("Tag verified", "Writing
  tag", "Tag write interrupted"), found on the A53, and so was the big Tag ID
  shown after writing. ThemeProvider (use-theme.tsx) provides the theme's text
  colour for the whole app; Banner provides its body colour inside that. A
  Text that names a colour keeps it, and text nested in a Text inherits from
  its parent as usual, so the provider is cleared inside each one.
*/
const ContainerColor = createContext<string | undefined>(undefined);
export const TextColorProvider = ContainerColor.Provider;

export const Text = forwardRef<NativeText, TextProps>(function Text(
  { style, children, ...props },
  ref,
) {
  const containerColor = useContext(ContainerColor);
  const flat = withGeist(style);
  if (containerColor === undefined) {
    return (
      <NativeText ref={ref} {...props} style={flat}>
        {children}
      </NativeText>
    );
  }
  return (
    <NativeText
      ref={ref}
      {...props}
      style={flat.color === undefined ? { ...flat, color: containerColor } : flat}
    >
      <ContainerColor.Provider value={undefined}>{children}</ContainerColor.Provider>
    </NativeText>
  );
});

export const TextInput = forwardRef<NativeTextInput, TextInputProps>(function TextInput(
  { style, ...props },
  ref,
) {
  return <NativeTextInput ref={ref} {...props} style={withGeist(style)} />;
});
