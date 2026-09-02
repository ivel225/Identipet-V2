import { useColorScheme } from "react-native";
import { palettes } from "./palette";
import { tokens, type Theme } from "./theme";

/**
 * The theme for the current system appearance.
 *
 * Separate from `theme.ts` so that module stays hook-free: `tests/theme.test.ts`
 * mocks `react-native` down to `Platform` alone in order to check the touch
 * target on both platforms, and a `useColorScheme` import at that module's
 * scope would break it for a reason that has nothing to do with what it tests.
 *
 * `useColorScheme` returns null before the setting is known — on first frame,
 * and on any platform that does not report one. Light is the answer then, not
 * dark: this is used outdoors in Cagayan de Oro daylight, where a dark screen
 * is the harder one to read.
 */
export function useTheme(): Theme {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  return { ...tokens, color: palettes[scheme], scheme };
}
