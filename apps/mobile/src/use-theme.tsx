import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useColorScheme } from "react-native";
import { palettes } from "./palette";
import { TextColorProvider } from "./components/text";
import { tokens, type Theme } from "./theme";
import { loadThemeChoice, resolveScheme, saveThemeChoice, type ThemeChoice } from "./theme-choice";

/**
 * The resolved theme, and the control over it.
 *
 * ## Why a provider and not a plain hook
 *
 * `useTheme` is called from a dozen components. Reading the stored preference
 * inside each of them would mean a dozen independent asynchronous reads that
 * settle at different moments — the header repainting a beat before the cards
 * under it, every time the app starts. One provider reads it once, and every
 * consumer changes together.
 *
 * It also makes the preference writable from one place. A hook reading storage
 * per component has nothing to notify when the Settings screen changes it.
 *
 * ## The fallback when there is no provider
 *
 * `useTheme` still works outside the provider, following the phone. That keeps
 * a component renderable in isolation — a test, a future screen mounted before
 * the tree is wired — rather than throwing about a provider whose absence has
 * nothing to do with what went wrong.
 */

interface ThemeControl {
  theme: Theme;
  choice: ThemeChoice;
  setChoice: (next: ThemeChoice) => void;
}

const ThemeContext = createContext<ThemeControl | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const reported = useColorScheme();

  /*
    Starts at `system`, then corrects once storage answers.

    AsyncStorage is asynchronous with no synchronous read, so the first frame
    cannot know the preference. Following the phone for that frame is the least
    surprising thing to show: it is what the app did before a preference
    existed, and it is right for everybody who never sets one.
  */
  const [choice, setChoiceState] = useState<ThemeChoice>("system");

  useEffect(() => {
    let live = true;
    void loadThemeChoice().then((stored) => {
      if (live) setChoiceState(stored);
    });
    return () => {
      live = false;
    };
  }, []);

  function setChoice(next: ThemeChoice) {
    // Applied immediately, persisted in the background. A control that waited
    // on a disk write before moving would feel broken on a slow phone.
    setChoiceState(next);
    void saveThemeChoice(next);
  }

  const value = useMemo<ThemeControl>(() => {
    const scheme = resolveScheme(choice, reported);
    return {
      theme: { ...tokens, color: palettes[scheme], scheme },
      choice,
      setChoice,
    };
    // `setChoice` is stable in effect — it only closes over a setState.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choice, reported]);

  /*
    Text that names no colour takes the theme's text colour. React Native draws
    it in the platform default otherwise, black on Android, so a label styled
    only for size (the big Tag ID after writing, notes on Scan) disappeared on
    the dark theme. Banners set their own body colour inside this.
  */
  return (
    <ThemeContext.Provider value={value}>
      <TextColorProvider value={value.theme.color.text}>{children}</TextColorProvider>
    </ThemeContext.Provider>
  );
}

/** The theme for the current appearance. */
export function useTheme(): Theme {
  const control = useContext(ThemeContext);
  const reported = useColorScheme();

  if (control) return control.theme;

  // No provider: follow the phone, which is what this did before the
  // preference existed.
  const scheme = resolveScheme("system", reported);
  return { ...tokens, color: palettes[scheme], scheme };
}

/**
 * The stored preference and a setter, for the control that changes it.
 *
 * Separate from `useTheme` so the hundred components that only need colours do
 * not re-render when the preference is written — and so the only thing able to
 * change it is something that deliberately asked for that power.
 */
export function useThemeChoice(): { choice: ThemeChoice; setChoice: (next: ThemeChoice) => void } {
  const control = useContext(ThemeContext);
  if (!control) {
    return { choice: "system", setChoice: () => {} };
  }
  return { choice: control.choice, setChoice: control.setChoice };
}
