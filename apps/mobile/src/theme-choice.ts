import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Scheme } from "./palette";

/**
 * The stored appearance preference.
 *
 * Three values, and `system` is one of them rather than the absence of a
 * choice. Following the phone was the behaviour before this existed, and it is
 * the right default — somebody who lets their handset dim at dusk expects the
 * field app to dim with it. A two-state toggle would take that away the first
 * time anybody touched it, with no way back.
 *
 * Kept apart from `theme.ts` so that module stays free of anything asynchronous
 * and free of React Native beyond `Platform`, which is what lets
 * `tests/theme.test.ts` mock the platform down to a single field.
 */

export const THEME_CHOICE_KEY = "identipet.theme-choice";

export type ThemeChoice = Scheme | "system";

export const THEME_CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

export function isThemeChoice(value: string | null): value is ThemeChoice {
  return value === "light" || value === "dark" || value === "system";
}

/**
 * Read the stored choice.
 *
 * `system` for anything unset, unreadable or unrecognised. An unrecognised
 * value is treated as unset rather than as an error: the only way one gets
 * there is a downgrade or a corrupted store, and refusing to render because
 * a preference is unfamiliar is a worse answer than following the phone.
 */
export async function loadThemeChoice(): Promise<ThemeChoice> {
  try {
    const raw = await AsyncStorage.getItem(THEME_CHOICE_KEY);
    return isThemeChoice(raw) ? raw : "system";
  } catch {
    return "system";
  }
}

/** Persist the choice. A failure to remember must not stop it applying. */
export async function saveThemeChoice(choice: ThemeChoice): Promise<void> {
  try {
    await AsyncStorage.setItem(THEME_CHOICE_KEY, choice);
  } catch {
    /*
      The theme still changes for this session; it just will not survive a
      restart. Refusing to apply a choice because it cannot be written down
      would be the worse trade.
    */
  }
}

/**
 * The scheme a choice resolves to, given what the phone reports.
 *
 * Pure, and exported, because this is the one piece of the feature with a
 * decision in it — everything else is storage and wiring. `system` follows the
 * phone; `null` from `useColorScheme` means the setting is not known yet, and
 * light is the answer then. This app is used outdoors in Cagayan de Oro
 * daylight, where a dark screen is the harder one to read.
 */
export function resolveScheme(choice: ThemeChoice, reported: string | null | undefined): Scheme {
  if (choice === "light" || choice === "dark") return choice;
  return reported === "dark" ? "dark" : "light";
}
